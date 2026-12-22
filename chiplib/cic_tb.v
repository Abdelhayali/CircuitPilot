`timescale 1ns/1ps
module cic_tb;
  reg clk = 0, rst_n = 0, b = 0; wire [18:0] d; wire v; integer i, l, bad = 0; real acc = 0, a2 = 0, u, want, e;
  cic dut (.clk(clk), .rst_n(rst_n), .en(1'b1), .bit_in(b), .data(d), .valid(v));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, cic_tb); #55 rst_n = 1;
    for (l = 1; l < 8; l = l + 1) begin
      u = l / 8.0;
      for (i = 0; i < 64 * 8; i = i + 1) begin @(negedge clk); acc = acc + u - b; a2 = a2 + acc - b; b = a2 > 0; end    // a second-order modulator
      @(posedge v); #1 want = 262144.0 * u; e = d - want; if (e < 0) e = -e; if (e > 262144.0 / 500) begin bad = bad + 1; $display("FAIL: input %f gives %0d, expected %f", u, d, want); end
    end
    if (!bad) $display("PASS: 7 levels within 0.2 percent"); $finish;
  end
endmodule
