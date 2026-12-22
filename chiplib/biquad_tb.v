// A 50 Hz notch at 500 samples per second, as used against mains hum on an ECG: 50 Hz must disappear and 10 Hz must stay.
`timescale 1ns/1ps
module biquad_tb;
  reg clk = 0, rst_n = 0, iv = 0; reg signed [15:0] x = 0; wire ov; wire signed [15:0] y; integer k, m, mx; integer res [0:1];
  biquad dut (.clk(clk), .rst_n(rst_n), .b0(18'sd63593), .b1(-18'sd102896), .b2(18'sd63593), .a1(-18'sd102896), .a2(18'sd61650), .in_valid(iv), .x(x), .out_valid(ov), .y(y));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, biquad_tb); #55 rst_n = 1;
    for (m = 0; m < 2; m = m + 1) begin
      mx = 0;
      for (k = 0; k < 800; k = k + 1) begin @(negedge clk); x = 10000 * $sin(6.283185307 * (m ? 10.0 : 50.0) * k / 500.0); iv = 1; @(negedge clk); iv = 0; wait (ov); @(negedge clk); if (k > 600 && y > mx) mx = y; end
      res[m] = mx;
    end
    if (res[0] < 200 && res[1] > 9500 && res[1] < 10500) $display("PASS: 50 Hz falls from 10000 to %0d, 10 Hz stays at %0d", res[0], res[1]); else $display("FAIL: 50 Hz %0d, 10 Hz %0d", res[0], res[1]);
    $finish;
  end
endmodule
