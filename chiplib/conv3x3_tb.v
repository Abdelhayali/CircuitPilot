`timescale 1ns/1ps
module conv3x3_tb;
  reg clk = 0, rst_n = 0, pv = 0, pf = 0; reg [7:0] p = 0; wire ov; wire [7:0] o; reg [7:0] im [0:511]; reg [71:0] k; integer x, y, i, n = 0, a, bad = 0, f; reg [31:0] s = 77;
  conv3x3 dut (.clk(clk), .rst_n(rst_n), .k(k), .shift(4'd0), .pix_valid(pv), .pix_first(pf), .pix(p), .out_valid(ov), .out(o));
  always #10 clk = ~clk;
  always @(negedge clk) if (ov) begin
    x = n % 30; y = n / 30; a = 0; for (i = 0; i < 9; i = i + 1) a = a + $signed({1'b0, im[(y + i / 3) * 32 + x + i % 3]}) * $signed(k[i*8 +: 8]);
    a = a < 0 ? 0 : a > 255 ? 255 : a; if (o !== a) begin bad = bad + 1; if (bad < 5) $display("FAIL: pixel %0d,%0d is %0d, expected %0d", x, y, o, a); end n = n + 1;
  end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, conv3x3_tb);
    k = {8'd1, 8'd2, 8'd1, 8'd0, 8'd0, 8'd0, -8'd1, -8'd2, -8'd1};                  // finds horizontal edges
    for (i = 0; i < 512; i = i + 1) begin s = s * 1103515245 + 12345; im[i] = s[23:16] / 3 + ((i / 32 > 7) ? 120 : 0); end
    #55 rst_n = 1;
    for (f = 0; f < 512; f = f + 1) begin @(posedge clk); #1 pv = 1; pf = (f == 0); p = im[f]; if (f % 7 == 3) begin @(posedge clk); #1 pv = 0; end end
    @(posedge clk); #1 pv = 0; #100;
    if (!bad && n == 420) $display("PASS: an image of 32 x 16 pixels, 420 results"); else $display("FAIL: %0d results, %0d wrong", n, bad); $finish;
  end
endmodule
