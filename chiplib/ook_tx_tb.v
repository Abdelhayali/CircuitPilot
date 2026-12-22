// Transmitter and receiver together: clocks that differ by 1 percent, short glitches on the line, and one damaged packet.
`timescale 1ns/1ps
module ook_tx_tb;
  reg clk = 0, clk2 = 0, rst_n = 0, wr = 0, send = 0, hurt = 0, gl = 0; reg [7:0] d = 0; wire busy, key, v, done, ok; wire [7:0] q; wire [4:0] len;
  reg [7:0] want [0:15]; integer i, p, n = 0, bad = 0, good = 0, refused = 0;
  ook_tx txm (.clk(clk), .rst_n(rst_n), .div(8'd15), .wr(wr), .wdata(d), .send(send), .busy(busy), .key(key));
  ook_rx_model rxm (.clk(clk2), .rst_n(rst_n), .div(8'd15), .din((key ^ gl) & ~hurt), .data(q), .valid(v), .done(done), .ok(ok), .length(len));
  always #10 clk = ~clk;
  always #10.1 clk2 = ~clk2;
  always #1370 begin gl = 1; #15 gl = 0; end
  always @(posedge clk2) begin
    if (v) begin if (!hurt && q !== want[n] && p != 3) begin bad = bad + 1; $display("FAIL: byte %0d is %h, sent %h", n, q, want[n]); end n = n + 1; end
    if (done) begin if (ok) good = good + 1; else refused = refused + 1; end
  end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, ook_tx_tb); #55 rst_n = 1;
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
module ook_rx_model (
  input  wire       clk, input wire rst_n, input wire [7:0] div, input wire din,
  output reg  [7:0] data, output reg valid,                    // one pulse per byte
  output reg        done, output reg ok, output reg [4:0] length
);
  reg [2:0] s; reg f; reg [7:0] cnt; reg last, halves; reg [15:0] w; reg [2:0] b; reg [1:0] st; reg [4:0] left; reg [7:0] crc; reg [3:0] err;
  localparam HUNT = 2'd0, LEN = 2'd1, DATA = 2'd2, CHK = 2'd3;
  function [7:0] crc8(input [7:0] c, input [7:0] d); integer k; begin crc8 = c ^ d; for (k = 0; k < 8; k = k + 1) crc8 = crc8[7] ? {crc8[6:0], 1'b0} ^ 8'h07 : {crc8[6:0], 1'b0}; end endfunction
  wire maj = (s[2] & s[1]) | (s[1] & s[0]) | (s[2] & s[0]);    // two of three: a single wrong sample does not matter
  wire sample = (cnt == {1'b0, div[7:1]});
  wire bitv = last, good = (last != f);                        // a proper Manchester bit has two different halves
  wire [15:0] wn = {w[14:0], bitv}; wire [7:0] by = wn[7:0];
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s <= 0; f <= 1'b0; cnt <= 0; last <= 1'b0; halves <= 1'b0; w <= 0; b <= 0; st <= HUNT; left <= 0; crc <= 0; err <= 0; data <= 0; valid <= 1'b0; done <= 1'b0; ok <= 1'b0; length <= 0; end
    else begin
      s <= {s[1:0], din}; f <= maj; valid <= 1'b0; done <= 1'b0;
      if (f != maj) cnt <= 0;                                  // an edge: a half bit begins here
      else cnt <= (cnt == div) ? 8'd0 : cnt + 8'd1;
      if (sample && f == maj) begin
        last <= f; halves <= ~halves;
        if (st == HUNT && !good) halves <= 1'b1;               // two equal halves in a row: the bit border is between them
        if (halves) begin
          w <= wn; b <= b + 3'd1;
          case (st)
            HUNT: if (wn == 16'hd391 && good) begin st <= LEN; b <= 0; crc <= 0; err <= 0; end
            default: begin
              if (!good) err <= (err == 4'd15) ? 4'd15 : err + 4'd1;
              if (b == 3'd7) case (st)
                LEN:  begin length <= by[4:0]; left <= by[4:0]; crc <= crc8(8'd0, by); st <= (by == 0 || by > 8'd16) ? HUNT : DATA; end
                DATA: begin data <= by; valid <= 1'b1; crc <= crc8(crc, by); left <= left - 5'd1; if (left == 5'd1) st <= CHK; end
                default: begin done <= 1'b1; ok <= (by == crc) && (err == 0) && good; st <= HUNT; end
              endcase
            end
          endcase
        end
      end
    end
endmodule
