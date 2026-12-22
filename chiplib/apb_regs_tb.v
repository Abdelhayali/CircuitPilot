`timescale 1ns/1ps
module apb_regs_tb;
  reg clk = 0, rst_n = 0, sel = 0, en = 0, wr = 0; reg [7:0] a = 0; reg [31:0] d = 0; wire [31:0] q; wire rdy, err; wire [127:0] c; integer i, bad = 0; reg e; reg [31:0] got;
  apb_regs dut (.pclk(clk), .presetn(rst_n), .psel(sel), .penable(en), .pwrite(wr), .paddr(a), .pwdata(d), .prdata(q), .pready(rdy), .pslverr(err), .ctrl(c), .status({32'd444, 32'd333, 32'd222, 32'd111}));
  always #10 clk = ~clk;
  task apb(input w, input [7:0] ad, input [31:0] v); begin @(negedge clk); sel = 1; wr = w; a = ad; d = v; @(negedge clk); en = 1; #1 e = err; got = q; @(negedge clk); sel = 0; en = 0; end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, apb_regs_tb); #55 rst_n = 1;
    for (i = 0; i < 4; i = i + 1) apb(1, i * 4, 32'hcafe0000 + i);
    for (i = 0; i < 4; i = i + 1) begin apb(0, i * 4, 0); if (got !== 32'hcafe0000 + i || e) bad = bad + 1; apb(0, 16 + i * 4, 0); if (got !== 111 * (i + 1) || e) bad = bad + 1; end
    apb(1, 8'h10, 5); if (!e) bad = bad + 1; apb(0, 8'h40, 0); if (!e) bad = bad + 1;
    if (!bad && c[63:32] === 32'hcafe0001) $display("PASS: write, read, status inputs and error answers"); else $display("FAIL: %0d wrong", bad); $finish;
  end
endmodule
