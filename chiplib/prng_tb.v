`timescale 1ns/1ps
module prng_tb;
  reg clk = 0, rst_n = 0; wire [31:0] q; integer i, ones = 0, bad = 0; reg [31:0] m;
  prng dut (.clk(clk), .rst_n(rst_n), .load(1'b0), .seed(32'd0), .en(1'b1), .q(q));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, prng_tb); @(negedge clk) rst_n = 1; m = 1;
    for (i = 0; i < 20000; i = i + 1) begin @(negedge clk); m = m[0] ? (m >> 1) ^ 32'h80200003 : m >> 1; ones = ones + q[0]; if (q !== m || (q == 1)) bad = bad + 1; end
    if (!bad && ones > 9700 && ones < 10300) $display("PASS: 20000 steps, %0d ones", ones); else $display("FAIL: %0d wrong, %0d ones", bad, ones); $finish;
  end
endmodule
