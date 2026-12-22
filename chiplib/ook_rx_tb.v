// Transmitter and receiver together: clocks that differ by 1 percent, short glitches on the line, and one damaged packet.
`timescale 1ns/1ps
module ook_rx_tb;
  reg clk = 0, clk2 = 0, rst_n = 0, wr = 0, send = 0, hurt = 0, gl = 0; reg [7:0] d = 0; wire busy, key, v, done, ok; wire [7:0] q; wire [4:0] len;
  reg [7:0] want [0:15]; integer i, p, n = 0, bad = 0, good = 0, refused = 0;
  ook_tx_model txm (.clk(clk), .rst_n(rst_n), .div(8'd15), .wr(wr), .wdata(d), .send(send), .busy(busy), .key(key));
  ook_rx rxm (.clk(clk2), .rst_n(rst_n), .div(8'd15), .din((key ^ gl) & ~hurt), .data(q), .valid(v), .done(done), .ok(ok), .length(len));
  always #10 clk = ~clk;
  always #10.1 clk2 = ~clk2;
  always #1370 begin gl = 1; #15 gl = 0; end
  always @(posedge clk2) begin
    if (v) begin if (!hurt && q !== want[n] && p != 3) begin bad = bad + 1; $display("FAIL: byte %0d is %h, sent %h", n, q, want[n]); end n = n + 1; end
    if (done) begin if (ok) good = good + 1; else refused = refused + 1; end
  end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, ook_rx_tb); #55 rst_n = 1;
    for (p = 0; p < 5; p = p + 1) begin
      n = 0;
      for (i = 0; i < 4 + p * 3; i = i + 1) begin @(negedge clk); d = p * 71 + i * 29 + 7; want[i] = d; wr = 1; end
      @(negedge clk); wr = 0; send = 1; @(negedge clk); send = 0;
      if (p == 3) begin #40000 hurt = 1; #2000 hurt = 0; end    // the signal drops out for a moment
      wait (!busy); #3000;
    end
    if (!bad && good == 4 && refused == 1) $display("PASS: 4 packets received, the damaged one refused"); else $display("FAIL: %0d good, %0d refused, %0d wrong bytes", good, refused, bad);
    $finish;
  end
endmodule

// the other side of the link, for the simulation only
module ook_tx_model (
  input  wire       clk, input wire rst_n, input wire [7:0] div,
  input  wire       wr, input wire [7:0] wdata,               // fill the packet first
  input  wire       send, output wire busy, output reg key
);
  reg [7:0] buff [0:15]; reg [4:0] len, i; reg [2:0] st; reg [7:0] sh, crc; reg [2:0] b; reg half; reg [7:0] cnt;
  localparam IDLE = 3'd0, PRE = 3'd1, SYNC = 3'd2, LEN = 3'd3, DATA = 3'd4, CHK = 3'd5, TAIL = 3'd6;
  assign busy = (st != IDLE);
  function [7:0] crc8(input [7:0] c, input [7:0] d); integer k; begin crc8 = c ^ d; for (k = 0; k < 8; k = k + 1) crc8 = crc8[7] ? {crc8[6:0], 1'b0} ^ 8'h07 : {crc8[6:0], 1'b0}; end endfunction
  integer j;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin len <= 0; i <= 0; st <= IDLE; sh <= 0; crc <= 0; b <= 0; half <= 1'b0; cnt <= 0; key <= 1'b0; for (j = 0; j < 16; j = j + 1) buff[j] <= 0; end
    else if (!busy) begin
      key <= 1'b0; cnt <= 0; half <= 1'b0; b <= 0; i <= 0; crc <= 0;
      if (wr && len < 5'd16) begin buff[len[3:0]] <= wdata; len <= len + 5'd1; end
      if (send && len != 0) begin st <= PRE; sh <= 8'haa; end
    end
    else begin
      key <= (st != TAIL) && (sh[7] ^ half);                   // 1 = on then off, 0 = off then on
      if (cnt != div) cnt <= cnt + 8'd1;
      else begin
        cnt <= 0; half <= ~half;
        if (half) begin
          b <= b + 3'd1; sh <= {sh[6:0], 1'b0};
          if (b == 3'd7) case (st)
            PRE:  begin i <= i + 5'd1; sh <= 8'haa; if (i == 5'd1) begin st <= SYNC; sh <= 8'hd3; i <= 0; end end
            SYNC: begin i <= i + 5'd1; sh <= 8'h91; if (i == 5'd1) begin st <= LEN; sh <= {3'd0, len}; crc <= crc8(8'd0, {3'd0, len}); i <= 0; end end
            LEN, DATA: begin i <= i + 5'd1; if (i == len) begin st <= CHK; sh <= crc; end else begin st <= DATA; sh <= buff[i[3:0]]; crc <= crc8(crc, buff[i[3:0]]); end end
            CHK:  begin st <= TAIL; end
            default: begin st <= IDLE; len <= 0; end           // a short silence ends the packet
          endcase
        end
      end
    end
endmodule
