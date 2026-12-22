`timescale 1ns/1ps
module crc32_tb;
  reg clk = 0, rst_n = 0, clr = 0, v = 0; reg [7:0] d = 0; wire [31:0] c; integer i;
  crc32 dut (.clk(clk), .rst_n(rst_n), .clear(clr), .valid(v), .data(d), .crc(c));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, crc32_tb); #55 rst_n = 1;
    for (i = 1; i < 10; i = i + 1) begin @(negedge clk); d = "0" + i; v = 1; end @(negedge clk); v = 0;
    if (c === 32'hcbf43926) $display("PASS: the check value of 123456789 is right"); else $display("FAIL: %h", c); $finish;
  end
endmodule
