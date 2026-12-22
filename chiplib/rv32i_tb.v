// Runs a program that uses every instruction group and leaves its results in memory.
`timescale 1ns/1ps
module rv32i_tb;
  reg clk = 0, rst_n = 0, irq = 0; wire v, halted; wire [31:0] a, wd; wire [3:0] ws; reg rdy = 0; reg [31:0] rd; reg [31:0] m [0:255]; integer i, n, bad = 0, cycles = 0;
  rv32i dut (.clk(clk), .rst_n(rst_n), .irq(irq), .valid(v), .addr(a), .wdata(wd), .wstrb(ws), .ready(rdy), .rdata(rd), .halted(halted));
  always #10 clk = ~clk;
  always @(posedge clk) begin                                   // memory that answers one clock later
    rdy <= rst_n && v && !rdy; rd <= m[a[9:2]]; cycles <= cycles + 1;
    if (v && !rdy) for (i = 0; i < 4; i = i + 1) if (ws[i]) m[a[9:2]][i*8 +: 8] <= wd[i*8 +: 8];
  end
  function [31:0] I(input [11:0] im, input [4:0] r1, input [2:0] f, input [4:0] d, input [6:0] o); I = {im, r1, f, d, o}; endfunction
  function [31:0] R(input [6:0] f7, input [4:0] r2, r1, input [2:0] f, input [4:0] d); R = {f7, r2, r1, f, d, 7'h33}; endfunction
  function [31:0] S(input [11:0] im, input [4:0] r2, r1, input [2:0] f); S = {im[11:5], r2, r1, f, im[4:0], 7'h23}; endfunction
  function [31:0] B(input [12:0] im, input [4:0] r2, r1, input [2:0] f); B = {im[12], im[10:5], r2, r1, f, im[4:1], im[11], 7'h63}; endfunction
  function [31:0] J(input [20:0] im, input [4:0] d); J = {im[20], im[10:1], im[11], im[19:12], d, 7'h6f}; endfunction
  task put(input [31:0] w); begin m[n] = w; n = n + 1; end endtask
  task store(input [4:0] r, input [11:0] at); put(S(at, r, 0, 2)); endtask
  task chk(input [11:0] at, input [31:0] w, input [8*16:1] s); if (m[at >> 2] !== w) begin bad = bad + 1; $display("FAIL: %0s gives %h, expected %h", s, m[at >> 2], w); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, rv32i_tb);
    for (i = 0; i < 256; i = i + 1) m[i] = 32'h13;
    m[0] = J(21'h40, 0);                                        // jump over the interrupt routine
    n = 4; put(I(1, 31, 0, 31, 7'h13)); put(32'h30200073);      // 0x10: x31 += 1, mret
    n = 16;
    put({20'h12345, 5'd1, 7'h37}); put(I(12'h678, 1, 0, 1, 7'h13)); store(1, 12'h300);          // lui, addi -> 12345678
    put(I(-12'd5, 0, 0, 2, 7'h13)); put(I(3, 0, 0, 3, 7'h13));                                  // x2 = -5, x3 = 3
    put(R(0, 3, 2, 0, 4)); store(4, 12'h304); put(R(7'h20, 3, 2, 0, 4)); store(4, 12'h308);     // add, sub
    put(R(0, 3, 2, 2, 4)); store(4, 12'h30c); put(R(0, 3, 2, 3, 4)); store(4, 12'h310);         // slt, sltu
    put(R(7'h20, 3, 2, 5, 4)); store(4, 12'h314); put(R(0, 3, 2, 5, 4)); store(4, 12'h318);     // sra, srl
    put(R(0, 3, 1, 1, 4)); store(4, 12'h31c); put(R(0, 1, 2, 4, 4)); store(4, 12'h320);         // sll, xor
    put(R(0, 3, 1, 6, 4)); store(4, 12'h324); put(R(0, 1, 2, 7, 4)); store(4, 12'h328);         // or, and
    put(I(12'h300, 0, 0, 5, 7'h03)); store(5, 12'h32c); put(I(12'h304, 0, 0, 5, 7'h03)); store(5, 12'h330);   // lb
    put(I(12'h305, 0, 4, 5, 7'h03)); store(5, 12'h334); put(I(12'h302, 0, 1, 5, 7'h03)); store(5, 12'h338);   // lbu, lh
    put(S(12'h33d, 1, 0, 0)); put(S(12'h33e, 1, 0, 1));                                         // sb, sh
    put(I(10, 0, 0, 6, 7'h13)); put(I(0, 0, 0, 7, 7'h13));                                      // loop: x7 = 10 + 9 + ... + 1
    put(R(0, 6, 7, 0, 7)); put(I(-12'd1, 6, 0, 6, 7'h13)); put(B(-13'd8, 0, 6, 1)); store(7, 12'h340);
    put(B(13'd8, 2, 3, 4)); put(I(1, 0, 0, 8, 7'h13)); put(B(13'd8, 2, 3, 6)); put(I(2, 0, 0, 8, 7'h13)); store(8, 12'h344);   // blt not taken, bltu taken
    put({12'h304, 5'd1, 3'd5, 5'd0, 7'h73});   // csrrwi: interrupts on
    put(J(21'd12, 9)); put(I(3, 0, 0, 10, 7'h13)); put(J(21'd12, 0)); put(I(5, 0, 0, 11, 7'h13)); put(I(0, 9, 0, 0, 7'h67)); store(10, 12'h348); store(11, 12'h34c);
    for (i = 0; i < 30; i = i + 1) put(32'h13);
    store(31, 12'h350); put({20'd1, 5'd12, 7'h17}); store(12, 12'h354); put(32'h00100073);      // auipc, ebreak
    #55 rst_n = 1;
    wait (dut.irq_en); @(negedge clk) irq = 1; wait (dut.in_irq); @(negedge clk) irq = 0;
    wait (halted); @(negedge clk);
    chk(12'h300, 32'h12345678, "lui + addi"); chk(12'h304, -32'd2, "add"); chk(12'h308, -32'd8, "sub"); chk(12'h30c, 1, "slt"); chk(12'h310, 0, "sltu");
    chk(12'h314, -32'd1, "sra"); chk(12'h318, 32'h1fffffff, "srl"); chk(12'h31c, 32'h91a2b3c0, "sll"); chk(12'h320, 32'hedcba983, "xor"); chk(12'h324, 32'h1234567b, "or"); chk(12'h328, 32'h12345678, "and");
    chk(12'h32c, 32'h78, "lb"); chk(12'h330, -32'd2, "lb negative"); chk(12'h334, 32'hff, "lbu"); chk(12'h338, 32'h1234, "lh"); chk(12'h33c, 32'h56787813, "sb and sh");
    chk(12'h340, 55, "the loop"); chk(12'h344, 1, "branches"); chk(12'h348, 3, "jal and jalr"); chk(12'h34c, 5, "jal"); chk(12'h350, 1, "interrupt");
    if (!bad) $display("PASS: every instruction group and the interrupt, %0d clocks", cycles);
    $finish;
  end
  initial begin #400000 $display("FAIL: the program did not end"); $finish; end
endmodule
