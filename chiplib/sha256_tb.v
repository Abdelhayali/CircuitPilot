`timescale 1ns/1ps
module sha256_tb;
  reg clk = 0, rst_n = 0, st = 0, f = 0; reg [511:0] b = 0; wire [255:0] h; wire dn, busy; integer bad = 0;
  sha256 dut (.clk(clk), .rst_n(rst_n), .start(st), .first(f), .block(b), .hash(h), .done(dn), .busy(busy));
  always #10 clk = ~clk;
  task go(input [511:0] x, input y); begin @(negedge clk); b = x; f = y; st = 1; @(negedge clk); st = 0; @(posedge dn); #1; end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, sha256_tb); #55 rst_n = 1;
    go({"abc", 8'h80, 416'd0, 64'd24}, 1);
    if (h !== 256'hba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad) begin bad = bad + 1; $display("FAIL: abc gives %h", h); end
    go({"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 8'h80, 56'd0}, 1); go({448'd0, 64'd448}, 0);
    if (h !== 256'h248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1) begin bad = bad + 1; $display("FAIL: the two-block message gives %h", h); end
    if (!bad) $display("PASS: the examples of the standard with one and two blocks"); $finish;
  end
endmodule
