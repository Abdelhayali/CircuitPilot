`timescale 1ns/1ps
module rom_sine_tb;
  reg clk = 0; reg [5:0] a = 0; wire [7:0] q; integer i, bad = 0; real w, e;
  rom_sine dut (.clk(clk), .addr(a), .data(q));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, rom_sine_tb);
    for (i = 0; i < 64; i = i + 1) begin @(negedge clk); a = i; @(negedge clk); w = 128 + 127 * $sin(6.283185307 * i / 64); e = q - w; if (e > 0.6 || e < -0.6) begin bad = bad + 1; $display("FAIL: value %0d is %0d", i, q); end end
    if (!bad) $display("PASS: 64 values of a sine"); $finish;
  end
endmodule
