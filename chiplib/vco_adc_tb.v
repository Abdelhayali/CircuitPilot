`timescale 1ns/1ps
module vco_adc_tb;
  reg clk = 0, rst_n = 0, vco = 0; wire [15:0] d; wire v; real half = 3.5714, w; integer k, bad = 0;
  vco_adc dut (.clk(clk), .rst_n(rst_n), .vco(vco), .gate(16'd999), .data(d), .valid(v));
  always #10 clk = ~clk;
  always #half vco = ~vco;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, vco_adc_tb); #55 rst_n = 1;
    for (k = 0; k < 4; k = k + 1) begin half = 6.5 - k * 1.3; @(posedge v); @(posedge v); #1 w = 20000.0 / (2 * half); if (d > w + 2 || d < w - 2) begin bad = bad + 1; $display("FAIL: %0d edges, expected %f", d, w); end end
    if (!bad) $display("PASS: four frequencies from 77 to 192 MHz with a 50 MHz clock"); $finish;
  end
endmodule
