`timescale 1ns/1ps
module cache_tb;
  reg clk = 0, rst_n = 0, v = 0; reg [15:0] a = 0; reg [31:0] wd = 0; reg [3:0] ws = 0; wire rdy, mv; wire [31:0] q, mwd; wire [15:0] ma; wire [3:0] mws; reg mr = 0; reg [31:0] mq;
  reg [31:0] m [0:255], model [0:255]; reg [31:0] s = 5; integer i, k, w = 0, bad = 0, slow = 0;
  cache dut (.clk(clk), .rst_n(rst_n), .flush(1'b0), .valid(v), .addr(a), .wdata(wd), .wstrb(ws), .ready(rdy), .rdata(q), .m_valid(mv), .m_addr(ma), .m_wdata(mwd), .m_wstrb(mws), .m_ready(mr), .m_rdata(mq));
  always #10 clk = ~clk;
  always @(posedge clk) begin                                  // a memory that needs 6 clocks
    mr <= 0; if (mv && !mr) begin w = w + 1; if (w == 6) begin w = 0; mr <= 1; mq <= m[ma[9:2]]; slow = slow + 1; for (k = 0; k < 4; k = k + 1) if (mws[k]) m[ma[9:2]][k*8 +: 8] = mwd[k*8 +: 8]; end end
  end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, cache_tb);
    for (i = 0; i < 256; i = i + 1) begin m[i] = i * 32'h1010101; model[i] = m[i]; end
    #55 rst_n = 1;
    for (i = 0; i < 1500; i = i + 1) begin
      s = s * 1103515245 + 12345; @(negedge clk); a = {6'd0, s[29] & s[28], s[27] & s[26], s[25:20], 2'd0}; ws = s[19:18] == 0 ? s[17:14] : 0; wd = s ^ 32'h5a5a1234; v = 1;
      @(posedge rdy); @(negedge clk); v = 0;
      if (ws == 0) begin if (q !== model[a[9:2]]) begin bad = bad + 1; if (bad < 5) $display("FAIL: address %h reads %h, expected %h", a, q, model[a[9:2]]); end end
      else for (k = 0; k < 4; k = k + 1) if (ws[k]) model[a[9:2]][k*8 +: 8] = wd[k*8 +: 8];
    end
    if (!bad && slow < 1500) $display("PASS: 1500 random accesses, %0d went to the slow memory", slow); $finish;
  end
endmodule
