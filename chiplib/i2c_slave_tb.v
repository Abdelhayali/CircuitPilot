// The master talks to the slave of the same library over a pulled-up bus.
`timescale 1ns/1ps
module i2c_slave_tb;
  reg clk = 0, rst_n = 0, go = 0, ack = 0; reg [1:0] cmd = 0; reg [7:0] d = 0; wire [7:0] q; wire nack, done, busy, m_scl, m_sda, s_sda; wire [127:0] regs; integer i, bad = 0;
  wire scl = ~m_scl, sda = ~(m_sda | s_sda);
  i2c_master_model mst (.clk(clk), .rst_n(rst_n), .div(10'd9), .cmd(cmd), .go(go), .tx_data(d), .ack_in(ack), .rx_data(q), .nack(nack), .done(done), .busy(busy), .scl_oe(m_scl), .scl_i(scl), .sda_oe(m_sda), .sda_i(sda));
  i2c_slave  dev (.clk(clk), .rst_n(rst_n), .addr(7'h42), .scl(scl), .sda(sda), .sda_oe(s_sda), .regs(regs));
  always #10 clk = ~clk;
  task run(input [1:0] c, input [7:0] v, input a); begin @(negedge clk); cmd = c; d = v; ack = a; go = 1; @(negedge clk); go = 0; @(posedge done); @(negedge clk); end endtask
  task ok(input want); if (nack !== want) begin bad = bad + 1; $display("FAIL: acknowledge is %b at %0t", nack, $time); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, i2c_slave_tb);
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
module i2c_master_model (
  input  wire       clk, input wire rst_n, input wire [9:0] div,
  input  wire [1:0] cmd, input wire go, input wire [7:0] tx_data, input wire ack_in,
  output reg  [7:0] rx_data, output reg nack, output reg done, output wire busy,
  output reg        scl_oe, input wire scl_i, output reg sda_oe, input wire sda_i
);
  reg [9:0] cnt; reg [1:0] q; reg [3:0] n; reg [8:0] sh; reg [1:0] c; reg run; reg [1:0] sd, sc;
  assign busy = run;
  wire stretched = (q == 2'd2) && !sc[1];                     // the slave holds scl low
  wire bitcmd = (c == 2'd1 || c == 2'd2);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin cnt <= 0; q <= 0; n <= 0; sh <= 0; c <= 0; run <= 1'b0; rx_data <= 0; nack <= 1'b0; done <= 1'b0; scl_oe <= 1'b0; sda_oe <= 1'b0; sd <= 2'b11; sc <= 2'b11; end
    else begin
      done <= 1'b0; sd <= {sd[0], sda_i}; sc <= {sc[0], scl_i};
      if (!run) begin
        if (go) begin run <= 1'b1; c <= cmd; q <= 0; n <= 0; cnt <= div; sh <= (cmd == 2'd1) ? {tx_data, 1'b1} : {8'hff, ~ack_in}; end
      end
      else if (cnt != 0) cnt <= cnt - 10'd1;
      else if (!stretched) begin
        cnt <= div; q <= q + 2'd1;
        case (q)
          2'd0: sda_oe <= bitcmd ? ~sh[8] : (c == 2'd3);      // data changes while scl is low
          2'd1: scl_oe <= 1'b0;                               // scl up
          2'd2: begin if (bitcmd) sh <= {sh[7:0], sd[1]}; else sda_oe <= (c == 2'd0); end   // sample, or start / stop edge
          2'd3: begin
            if (c != 2'd3) scl_oe <= 1'b1;                    // scl down; the bus stays free after a stop
            n <= n + 4'd1;
            if (!bitcmd || n == 4'd8) begin run <= 1'b0; done <= 1'b1; if (bitcmd) begin rx_data <= sh[8:1]; nack <= sh[0]; end end
          end
        endcase
      end
    end
endmodule
