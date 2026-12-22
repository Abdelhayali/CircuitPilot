`timescale 1ns/1ps
module cordic_tb;
  reg clk = 0, rst_n = 0, st = 0; reg [15:0] a = 0; wire dn; wire signed [15:0] c, s; integer i, bad = 0; real e, worst = 0, w;
  cordic dut (.clk(clk), .rst_n(rst_n), .start(st), .angle(a), .done(dn), .cosine(c), .sine(s));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, cordic_tb); #55 rst_n = 1;
    for (i = 0; i < 128; i = i + 1) begin
      @(negedge clk); a = i * 512 + 37; st = 1; @(negedge clk); st = 0; @(posedge dn); #1 w = 6.283185307 * a / 65536;
      e = c - 16384 * $cos(w); if (e < 0) e = -e; if (e > worst) worst = e; e = s - 16384 * $sin(w); if (e < 0) e = -e; if (e > worst) worst = e;
    end
    if (worst < 4) $display("PASS: 128 angles, largest error %0.1f of 16384", worst); else $display("FAIL: largest error %0.1f of 16384", worst); $finish;
  end
endmodule
