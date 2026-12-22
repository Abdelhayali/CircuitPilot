`timescale 1ns/1ps
module ram_dp_tb;
  reg wc = 0, rc = 0, we = 0; reg [5:0] wa = 0, ra = 0; reg [7:0] d = 0; wire [7:0] q; integer i, k, bad = 0;
  ram_dp dut (.wclk(wc), .we(we), .waddr(wa), .wdata(d), .rclk(rc), .re(1'b1), .raddr(ra), .rdata(q));
  always #10 wc = ~wc;
  always #7 rc = ~rc;
  initial begin $dumpfile("waves.vcd"); $dumpvars(0, ram_dp_tb); for (i = 0; i < 64; i = i + 1) begin @(negedge wc); wa = i; d = i * 7 + 1; we = 1; end @(negedge wc) we = 0; end
  initial begin
    #400;                                                      // reading follows writing while both are busy
    for (k = 0; k < 64; k = k + 1) begin wait (i > k + 1 || i == 64); @(negedge rc); ra = k; @(negedge rc); if (q !== ((k * 7 + 1) & 8'hff)) begin bad = bad + 1; $display("FAIL: word %0d is %h", k, q); end end
    if (!bad) $display("PASS: 64 words written and read at the same time"); $finish;
  end
endmodule
