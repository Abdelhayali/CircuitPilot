`timescale 1ns/1ps
module spi_slave_tb;
  reg clk = 0, rst_n = 0, sclk = 0, cs_n = 1, mosi = 0; wire miso; wire [127:0] regs; reg [7:0] q; integer i, k, bad = 0;
  spi_slave dut (.clk(clk), .rst_n(rst_n), .sclk(sclk), .cs_n(cs_n), .mosi(mosi), .miso(miso), .regs(regs));
  always #5 clk = ~clk;
  task xfer(input [7:0] d); begin for (k = 7; k >= 0; k = k - 1) begin mosi = d[k]; #60 sclk = 1; q[k] = miso; #60 sclk = 0; end end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, spi_slave_tb);
    #55 rst_n = 1; #100;
    cs_n = 0; #100 xfer(8'h00); for (i = 0; i < 16; i = i + 1) xfer(i * 11 + 3); #100 cs_n = 1; #200;
    cs_n = 0; #100 xfer(8'h80); for (i = 0; i < 16; i = i + 1) begin xfer(0); if (q !== ((i * 11 + 3) & 8'hff)) begin bad = bad + 1; $display("FAIL: register %0d reads %h", i, q); end end #100 cs_n = 1;
    if (regs[47:40] !== 8'd58) begin bad = bad + 1; $display("FAIL: the register output is wrong"); end
    if (!bad) $display("PASS: 16 registers written and read back");
    $finish;
  end
endmodule
