`timescale 1ns/1ps
module fir8_tb;
  reg clk = 0, rst_n = 0, cw = 0, iv = 0; reg [2:0] ca = 0; reg signed [11:0] cd = 0, x = 0; wire ov, busy; wire signed [11:0] y; reg signed [11:0] c [0:7], h [0:7]; integer i, k, a, bad = 0; reg [31:0] s = 4;
  fir8 dut (.clk(clk), .rst_n(rst_n), .cw(cw), .caddr(ca), .cdata(cd), .in_valid(iv), .x(x), .out_valid(ov), .y(y), .busy(busy));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, fir8_tb); #55 rst_n = 1;
    for (i = 0; i < 8; i = i + 1) begin s = s * 1103515245 + 12345; c[i] = $signed(s[27:16]) / 3; h[i] = 0; @(negedge clk); cw = 1; ca = i; cd = c[i]; end @(negedge clk) cw = 0;
    for (k = 0; k < 100; k = k + 1) begin
      s = s * 1103515245 + 12345; for (i = 7; i > 0; i = i - 1) h[i] = h[i-1]; h[0] = s[27:16]; @(negedge clk); x = h[0]; iv = 1; @(negedge clk); iv = 0; wait (ov); @(negedge clk);
      a = 1024; for (i = 0; i < 8; i = i + 1) a = a + c[i] * h[i]; a = a >>> 11; if (a > 2047) a = 2047; if (a < -2048) a = -2048;
      if (y !== a) begin bad = bad + 1; if (bad < 5) $display("FAIL: sample %0d is %0d, expected %0d", k, y, a); end
    end
    if (!bad) $display("PASS: 100 samples"); $finish;
  end
endmodule
