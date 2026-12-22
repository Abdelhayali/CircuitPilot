`timescale 1ns/1ps
module debounce_tb;
  reg clk = 0, rst_n = 0, b = 0; wire l, p, r; integer np = 0, nr = 0, i;
  debounce dut (.clk(clk), .rst_n(rst_n), .hold(20'd50), .button(b), .level(l), .pressed(p), .released(r));
  always #10 clk = ~clk;
  always @(posedge clk) if (rst_n) begin np = np + p; nr = nr + r; end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, debounce_tb); #55 rst_n = 1;
    for (i = 0; i < 9; i = i + 1) #(100 + i * 37) b = ~b;
    #3000;
    for (i = 0; i < 9; i = i + 1) #(100 + i * 41) b = ~b;
    #3000;
    if (np == 1 && nr == 1 && !l) $display("PASS: one press and one release in spite of the bouncing"); else $display("FAIL: %0d presses, %0d releases", np, nr);
    $finish;
  end
endmodule
