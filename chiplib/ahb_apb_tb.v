`timescale 1ns/1ps
module ahb_apb_tb;
  reg clk = 0, rst_n = 0, sel = 0, wr = 0; reg [31:0] a = 0, wd = 0; reg [1:0] tr = 0; wire [31:0] q, pw; wire hr, resp, pe, pwr; wire [3:0] ps; wire [11:0] pa; reg [31:0] m [0:63]; reg [3:0] rdy = 0; integer i, bad = 0; reg [31:0] got; reg e;
  ahb_apb dut (.hclk(clk), .hresetn(rst_n), .hsel(sel), .haddr(a), .htrans(tr), .hwrite(wr), .hready_in(hr), .hwdata(wd), .hrdata(q), .hready(hr), .hresp(resp), .psel(ps), .penable(pe), .pwrite(pwr), .paddr(pa), .pwdata(pw), .prdata({4{m[{ps[3] | ps[2], ps[3] | ps[1], pa[5:2]}]}}), .pready(rdy), .pslverr({4{pa[11]}}));
  always #10 clk = ~clk;
  always @(posedge clk) begin rdy <= (|ps && !(pe && |rdy)) ? {4{pe}} : 4'd0; if (|ps && pe && |rdy && pwr && !pa[11]) m[{ps[3] | ps[2], ps[3] | ps[1], pa[5:2]}] <= pw; end   // slaves with one wait state
  task bus(input w, input [31:0] ad, input [31:0] d); begin @(negedge clk); sel = 1; tr = 2; wr = w; a = ad; @(negedge clk); sel = 0; tr = 0; wd = d; e = 0; while (!hr) begin e = e | resp; @(negedge clk); end got = q; end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, ahb_apb_tb); #55 rst_n = 1;
    for (i = 0; i < 64; i = i + 1) bus(1, {18'd0, i[5:4], 6'd0, i[3:0], 2'd0}, i * 32'h11111 + 7);
    for (i = 0; i < 64; i = i + 1) begin bus(0, {18'd0, i[5:4], 6'd0, i[3:0], 2'd0}, 0); if (got !== i * 32'h11111 + 7 || e) begin bad = bad + 1; if (bad < 4) $display("FAIL: word %0d reads %h", i, got); end end
    bus(0, 32'h800, 0); if (!e) begin bad = bad + 1; $display("FAIL: no error answer"); end
    if (!bad) $display("PASS: 64 words in four slaves with wait states, and an error answer"); $finish;
  end
endmodule
