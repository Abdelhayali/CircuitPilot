`timescale 1ns/1ps
module mac4_tb;
  reg clk = 0, rst_n = 0, clr = 0, en = 0; reg [31:0] a = 0, b = 0, s = 9; wire signed [23:0] acc; integer i, k, want = 0, bad = 0;
  mac4 dut (.clk(clk), .rst_n(rst_n), .clear(clr), .en(en), .a(a), .b(b), .acc(acc));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, mac4_tb); #55 rst_n = 1;
    for (i = 0; i < 200; i = i + 1) begin
      @(negedge clk); s = s * 1103515245 + 12345; a = s; s = s * 1103515245 + 12345; b = s; clr = (i % 50 == 0); en = 1; if (clr) want = 0;
      for (k = 0; k < 4; k = k + 1) want = want + $signed(a[k*8 +: 8]) * $signed(b[k*8 +: 8]);
      if (i % 50 == 49) begin @(negedge clk); en = 0; clr = 0; @(negedge clk); if (acc !== want) begin bad = bad + 1; $display("FAIL: %0d, expected %0d", acc, want); end end
    end
    if (!bad) $display("PASS: 4 sums of 200 products"); $finish;
  end
endmodule
