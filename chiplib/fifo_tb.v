`timescale 1ns/1ps
module fifo_tb;
  reg clk = 0, rst_n = 0, wr = 0, rd = 0; reg [7:0] d = 0; wire [7:0] q; wire full, empty; wire [4:0] lv; integer i, in = 0, out = 0, bad = 0, seen = 0; reg [31:0] s = 1;
  fifo dut (.clk(clk), .rst_n(rst_n), .wr(wr), .wdata(d), .full(full), .rd(rd), .rdata(q), .empty(empty), .level(lv));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, fifo_tb); #55 rst_n = 1;
    for (i = 0; i < 3000; i = i + 1) begin
      @(negedge clk); s = s * 1103515245 + 12345; d = in * 5 + 3; wr = (i / 200) % 2 ? s[20] : (s[20] | s[21]); rd = (i / 200) % 2 ? (s[22] | s[23]) : s[22]; #1;
      if (rd && !empty) begin if (q !== ((out * 5 + 3) & 8'hff)) bad = bad + 1; out = out + 1; end
      if (wr && !full) in = in + 1;
      if (full) seen = seen + 1;
    end
    if (!bad && seen > 0 && out > 1000) $display("PASS: %0d bytes in order, full and empty reached", out); else $display("FAIL: %0d wrong of %0d, full seen %0d times", bad, out, seen);
    $finish;
  end
endmodule
