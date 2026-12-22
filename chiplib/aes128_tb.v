// The two examples of the standard (FIPS 197).
`timescale 1ns/1ps
module aes128_tb;
  reg clk = 0, rst_n = 0, st = 0; reg [127:0] k = 0, p = 0; wire [127:0] c; wire dn, busy; integer bad = 0;
  aes128 dut (.clk(clk), .rst_n(rst_n), .start(st), .key(k), .plain(p), .cipher(c), .done(dn), .busy(busy));
  always #10 clk = ~clk;
  task enc(input [127:0] a, b, w); begin @(negedge clk); k = a; p = b; st = 1; @(negedge clk); st = 0; @(posedge dn); #1 if (c !== w) begin bad = bad + 1; $display("FAIL: %h, expected %h", c, w); end end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, aes128_tb); #55 rst_n = 1;
    enc(128'h2b7e151628aed2a6abf7158809cf4f3c, 128'h3243f6a8885a308d313198a2e0370734, 128'h3925841d02dc09fbdc118597196a0b32);
    enc(128'h000102030405060708090a0b0c0d0e0f, 128'h00112233445566778899aabbccddeeff, 128'h69c4e0d86a7b0430d8cdb78070b4c55a);
    if (!bad) $display("PASS: both examples of the AES standard"); $finish;
  end
endmodule
