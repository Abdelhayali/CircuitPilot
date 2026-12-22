`timescale 1ns/1ps
module arbiter4_tb;
  reg clk = 0, rst_n = 0; reg [3:0] rq = 0; wire [3:0] g; integer i, k, n [0:3], hold = 0, bad = 0;
  arbiter4 dut (.clk(clk), .rst_n(rst_n), .req(rq), .grant(g));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, arbiter4_tb); for (k = 0; k < 4; k = k + 1) n[k] = 0; #55 rst_n = 1; @(negedge clk) rq = 4'hf;
    for (i = 0; i < 400; i = i + 1) begin @(negedge clk); if ((g & (g - 1)) != 0) bad = bad + 1; rq = 4'hf; if (g != 0) begin hold = hold + 1; if (hold == 3) begin for (k = 0; k < 4; k = k + 1) n[k] = n[k] + g[k]; rq = ~g; hold = 0; end end end
    for (k = 0; k < 4; k = k + 1) if (n[k] < 24 || n[k] > 35) bad = bad + 1;
    if (!bad) $display("PASS: turns %0d %0d %0d %0d", n[0], n[1], n[2], n[3]); else $display("FAIL: turns %0d %0d %0d %0d", n[0], n[1], n[2], n[3]); $finish;
  end
endmodule
