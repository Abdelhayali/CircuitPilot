`timescale 1ns/1ps
module pwm4_tb;
  reg clk = 0, rst_n = 0, en = 0; wire [3:0] p; wire t; integer h [0:3]; integer i, k;
  pwm4 dut (.clk(clk), .rst_n(rst_n), .en(en), .period(12'd99), .duty0(12'd0), .duty1(12'd25), .duty2(12'd60), .duty3(12'd100), .pwm(p), .tick(t));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, pwm4_tb);
    for (k = 0; k < 4; k = k + 1) h[k] = 0;
    #55 rst_n = 1; repeat (3) @(negedge clk); en = 1; @(negedge clk);
    for (i = 0; i < 1000; i = i + 1) begin for (k = 0; k < 4; k = k + 1) h[k] = h[k] + p[k]; @(negedge clk); end
    if (h[0] == 0 && h[1] == 250 && h[2] == 600 && h[3] == 1000) $display("PASS: duty 0, 25, 60 and 100 percent"); else $display("FAIL: %0d %0d %0d %0d of 1000", h[0], h[1], h[2], h[3]);
    $finish;
  end
endmodule
