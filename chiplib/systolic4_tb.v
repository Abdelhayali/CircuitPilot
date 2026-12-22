`timescale 1ns/1ps
module systolic4_tb;
  reg clk = 0, rst_n = 0, st = 0; reg [31:0] ac = 0, br = 0, s = 3; reg [3:0] sel = 0; wire done; wire signed [19:0] r; reg signed [7:0] a [0:3][0:3], b [0:3][0:3]; integer n, i, j, k, w, bad = 0;
  systolic4 dut (.clk(clk), .rst_n(rst_n), .start(st), .a_col(ac), .b_row(br), .done(done), .sel(sel), .result(r));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, systolic4_tb); #55 rst_n = 1;
    for (n = 0; n < 10; n = n + 1) begin
      for (i = 0; i < 4; i = i + 1) for (j = 0; j < 4; j = j + 1) begin s = s * 1103515245 + 12345; a[i][j] = n == 0 ? -128 : s[23:16]; b[i][j] = n == 0 ? -128 : s[31:24]; end
      for (k = 0; k < 4; k = k + 1) begin @(negedge clk); st = (k == 0); ac = {a[3][k], a[2][k], a[1][k], a[0][k]}; br = {b[k][3], b[k][2], b[k][1], b[k][0]}; end
      @(negedge clk); ac = 32'hxxxxxxxx; br = 32'hxxxxxxxx; @(posedge done);
      for (i = 0; i < 4; i = i + 1) for (j = 0; j < 4; j = j + 1) begin w = 0; for (k = 0; k < 4; k = k + 1) w = w + a[i][k] * b[k][j]; sel = i * 4 + j; #1 if (r !== w) begin bad = bad + 1; if (bad < 6) $display("FAIL: element %0d,%0d is %0d, expected %0d", i, j, r, w); end end
    end
    if (!bad) $display("PASS: 10 matrix products of 4 x 4"); $finish;
  end
endmodule
