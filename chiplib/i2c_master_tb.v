// The master talks to the slave of the same library over a pulled-up bus.
`timescale 1ns/1ps
module i2c_master_tb;
  reg clk = 0, rst_n = 0, go = 0, ack = 0; reg [1:0] cmd = 0; reg [7:0] d = 0; wire [7:0] q; wire nack, done, busy, m_scl, m_sda, s_sda; wire [127:0] regs; integer i, bad = 0;
  wire scl = ~m_scl, sda = ~(m_sda | s_sda);
  i2c_master mst (.clk(clk), .rst_n(rst_n), .div(10'd9), .cmd(cmd), .go(go), .tx_data(d), .ack_in(ack), .rx_data(q), .nack(nack), .done(done), .busy(busy), .scl_oe(m_scl), .scl_i(scl), .sda_oe(m_sda), .sda_i(sda));
  i2c_slave_model dev (.clk(clk), .rst_n(rst_n), .addr(7'h42), .scl(scl), .sda(sda), .sda_oe(s_sda), .regs(regs));
  always #10 clk = ~clk;
  task run(input [1:0] c, input [7:0] v, input a); begin @(negedge clk); cmd = c; d = v; ack = a; go = 1; @(negedge clk); go = 0; @(posedge done); @(negedge clk); end endtask
  task ok(input want); if (nack !== want) begin bad = bad + 1; $display("FAIL: acknowledge is %b at %0t", nack, $time); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, i2c_master_tb);
    #55 rst_n = 1;
    run(0, 0, 0); run(1, 8'h84, 0); ok(0); run(1, 8'h03, 0); ok(0);
    for (i = 0; i < 6; i = i + 1) begin run(1, 8'h51 + i * 23, 0); ok(0); end run(3, 0, 0);
    run(0, 0, 0); run(1, 8'h84, 0); run(1, 8'h03, 0); run(0, 0, 0); run(1, 8'h85, 0); ok(0);
    for (i = 0; i < 6; i = i + 1) begin run(2, 0, i < 5); if (q !== ((8'h51 + i * 23) & 8'hff)) begin bad = bad + 1; $display("FAIL: byte %0d reads %h", i, q); end end run(3, 0, 0);
    run(0, 0, 0); run(1, 8'h20, 0); ok(1); run(3, 0, 0);        // nobody has this address
    if (regs[31:24] !== 8'h51) begin bad = bad + 1; $display("FAIL: register 3 holds %h", regs[31:24]); end
    if (!bad) $display("PASS: write, repeated start, read, and a missing device");
    $finish;
  end
endmodule

// the other side of the link, for the simulation only
module i2c_slave_model (
  input  wire clk, input wire rst_n, input wire [6:0] addr,
  input  wire scl, input wire sda, output reg sda_oe,
  output wire [127:0] regs                                    // register 0 in bits 7..0
);
  reg [2:0] c, d; reg [3:0] n; reg [7:0] sh; reg [1:0] st; reg [3:0] p; reg rd; reg [7:0] r [0:15];
  localparam IDLE = 2'd0, ADDR = 2'd1, PTR = 2'd2, DATA = 2'd3;
  wire rise = (c[2:1] == 2'b01), fall = (c[2:1] == 2'b10);
  wire start = c[2] & c[1] & (d[2:1] == 2'b10), stop = c[2] & c[1] & (d[2:1] == 2'b01);
  genvar g; generate for (g = 0; g < 16; g = g + 1) begin : o assign regs[g*8 +: 8] = r[g]; end endgenerate
  integer i;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin c <= 3'b111; d <= 3'b111; n <= 0; sh <= 0; st <= IDLE; p <= 0; rd <= 1'b0; sda_oe <= 1'b0; for (i = 0; i < 16; i = i + 1) r[i] <= 0; end
    else begin
      c <= {c[1:0], scl}; d <= {d[1:0], sda};
      if (start) begin st <= ADDR; n <= 0; rd <= 1'b0; sda_oe <= 1'b0; end
      else if (stop) begin st <= IDLE; sda_oe <= 1'b0; end
      else if (st != IDLE) begin
        if (rise) begin
          n <= n + 4'd1;
          if (n < 4'd8) sh <= {sh[6:0], d[1]};
          else if (rd && d[1]) st <= IDLE;                     // the master wants no more
        end
        if (fall) begin
          sda_oe <= 1'b0;
          if (n == 4'd8) begin                                 // the ACK bit begins
            if (st == ADDR) begin if (sh[7:1] == addr) sda_oe <= 1'b1; else st <= IDLE; end
            else if (!rd) begin
              sda_oe <= 1'b1;
              if (st == PTR) p <= sh[3:0]; else begin r[p] <= sh; p <= p + 4'd1; end
            end
          end
          else if (n == 4'd9) begin                            // the next byte begins
            n <= 0;
            if (st == ADDR) begin st <= sh[0] ? DATA : PTR; rd <= sh[0]; end
            else if (st == PTR) st <= DATA;
            if (rd || (st == ADDR && sh[0])) begin sh <= r[p]; p <= p + 4'd1; sda_oe <= ~r[p][7]; end
          end
          else if (rd) sda_oe <= ~sh[7];                       // sh moves up at every rising edge
        end
      end
    end
endmodule
