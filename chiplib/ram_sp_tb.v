`timescale 1ns/1ps
module ram_sp_tb;
  reg clk = 0, en = 1; reg [3:0] we = 0; reg [5:0] a = 0; reg [31:0] d = 0; wire [31:0] q; integer i, bad = 0;
  ram_sp dut (.clk(clk), .en(en), .we(we), .addr(a), .wdata(d), .rdata(q));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, ram_sp_tb);
    for (i = 0; i < 64; i = i + 1) begin @(negedge clk); a = i; d = i * 32'h01234567; we = 4'hf; end
    for (i = 0; i < 64; i = i + 2) begin @(negedge clk); a = i; d = 32'hffffffff; we = 4'b0010; end
    @(negedge clk) we = 0;
    for (i = 0; i < 64; i = i + 1) begin a = i; @(negedge clk); if (q !== ((i * 32'h01234567) | (i % 2 ? 0 : 32'h0000ff00))) begin bad = bad + 1; $display("FAIL: word %0d is %h", i, q); end end
    if (!bad) $display("PASS: 64 words and the byte mask"); $finish;
  end
endmodule
