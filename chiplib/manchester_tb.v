`timescale 1ns/1ps
module manchester_tb;
  reg clk = 0, clk2 = 0, rst_n = 0, st = 0; reg [7:0] d = 0; wire busy, line, v; wire [7:0] q; integer i, got = 0, bad = 0;
  always #10 clk = ~clk;
  always #10.2 clk2 = ~clk2;                                   // the receiver has its own clock, 2 percent slower
  manchester txm (.clk(clk), .rst_n(rst_n), .tx_data(d), .tx_start(st), .tx_busy(busy), .txd(line), .rxd(1'b0), .rx_data(), .rx_valid());
  manchester rxm (.clk(clk2), .rst_n(rst_n), .tx_data(8'd0), .tx_start(1'b0), .tx_busy(), .txd(), .rxd(line), .rx_data(q), .rx_valid(v));
  always @(posedge clk2) if (v) begin got = got + 1; if (q !== d) begin bad = bad + 1; $display("FAIL: sent %h received %h", d, q); end end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, manchester_tb); #55 rst_n = 1;
    for (i = 0; i < 16; i = i + 1) begin @(negedge clk); d = i * 53 + 1; st = 1; @(negedge clk); st = 0; wait (!busy); #1500; end
    if (got == 16 && !bad) $display("PASS: 16 frames with clocks that differ by 2 percent"); else $display("FAIL: %0d of 16 received, %0d wrong", got, bad);
    $finish;
  end
endmodule
