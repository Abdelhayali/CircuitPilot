// RISC-V processor core, RV32I base instruction set with one external interrupt. Small: one shared adder path, 3 to 5 clocks per
// instruction. One bus for program and data: a transfer starts when valid is high and ends in the clock where ready is high.
module rv32i (
  input  wire        clk, input wire rst_n, input wire irq,
  output wire        valid, output wire [31:0] addr, output wire [31:0] wdata, output wire [3:0] wstrb,   // wstrb = 0: read
  input  wire        ready, input wire [31:0] rdata,
  output reg         halted                                   // an unknown instruction or EBREAK stops the core
);
  localparam FETCH = 2'd0, EXEC = 2'd1, MEM = 2'd2, STOP = 2'd3;
  reg [1:0] st; reg [31:0] pc, ir, a, b, mepc; reg in_irq, irq_en;
  reg [31:0] x [1:31];

  wire take_irq = irq && irq_en && !in_irq && st == FETCH;

  // the parts of the instruction
  wire [6:0] op = ir[6:0]; wire [2:0] f3 = ir[14:12]; wire [4:0] rd = ir[11:7];
  wire lui = op == 7'h37, auipc = op == 7'h17, jal = op == 7'h6f, jalr = op == 7'h67, br = op == 7'h63, ld = op == 7'h03, sto = op == 7'h23, opi = op == 7'h13, opr = op == 7'h33, fence = op == 7'h0f, sys = op == 7'h73;
  wire mret = sys && ir[31:7] == 25'h0604000, csr = sys && f3 != 0;
  wire known = lui | auipc | jal | jalr | br | ld | sto | opi | (opr && (ir[31:25] == 0 || ir[31:25] == 7'h20)) | fence | mret | csr;
  wire [31:0] immi = {{20{ir[31]}}, ir[31:20]}, imms = {{20{ir[31]}}, ir[31:25], ir[11:7]}, immu = {ir[31:12], 12'd0};
  wire [31:0] immb = {{20{ir[31]}}, ir[7], ir[30:25], ir[11:8], 1'b0}, immj = {{12{ir[31]}}, ir[19:12], ir[20], ir[30:21], 1'b0};

  // arithmetic
  wire [31:0] y = opr || br ? b : immi;
  wire sub = br || (opr && ir[30]) || ((opr || opi) && (f3 == 3'd2 || f3 == 3'd3));
  wire [32:0] sum = {1'b0, a} + {1'b0, y ^ {32{sub}}} + {32'd0, sub};
  wire ltu = ~sum[32], lt = (a[31] ^ y[31]) ? a[31] : ltu, eq = (a == b);
  wire signed [32:0] sra_in = {ir[30] & a[31], a}; wire [32:0] shr = sra_in >>> y[4:0];
  reg [31:0] alu;
  always @* case (f3)
    3'd0: alu = sum[31:0];
    3'd1: alu = a << y[4:0];
    3'd2: alu = {31'd0, lt};
    3'd3: alu = {31'd0, ltu};
    3'd4: alu = a ^ y;
    3'd5: alu = shr[31:0];
    3'd6: alu = a | y;
    default: alu = a & y;
  endcase
  reg take;
  always @* case (f3) 3'd0: take = eq; 3'd1: take = ~eq; 3'd4: take = lt; 3'd5: take = ~lt; 3'd6: take = ltu; 3'd7: take = ~ltu; default: take = 1'b0; endcase

  // memory
  wire [31:0] ea = a + (sto ? imms : immi);
  assign valid = (st == FETCH && !take_irq) || st == MEM;
  assign addr = (st == MEM) ? {ea[31:2], 2'b00} : {pc[31:2], 2'b00};
  assign wdata = (f3[1:0] == 2'd0) ? {4{b[7:0]}} : (f3[1:0] == 2'd1) ? {2{b[15:0]}} : b;
  assign wstrb = (st == MEM && sto) ? ((f3[1:0] == 2'd0) ? 4'b0001 << ea[1:0] : (f3[1:0] == 2'd1) ? 4'b0011 << {ea[1], 1'b0} : 4'b1111) : 4'b0000;
  wire [31:0] rs = rdata >> {ea[1:0], 3'b000};
  wire [31:0] lv = (f3[1:0] == 2'd0) ? {{24{~f3[2] & rs[7]}}, rs[7:0]} : (f3[1:0] == 2'd1) ? {{16{~f3[2] & rs[15]}}, rs[15:0]} : rdata;

  // interrupt: jumps to address 0x10 and remembers where it was in mepc; MRET goes back. CSR 0x304 bit 0 switches it on, 0x341 is mepc.
  wire [31:0] csr_q = ir[31:20] == 12'h304 ? {31'd0, irq_en} : ir[31:20] == 12'h341 ? mepc : 32'd0;
  wire [31:0] csr_s = f3[2] ? {27'd0, ir[19:15]} : a;
  wire [31:0] csr_d = f3[1:0] == 2'd1 ? csr_s : f3[1:0] == 2'd2 ? (csr_q | csr_s) : (csr_q & ~csr_s);

  wire [31:0] pc4 = pc + 32'd4;
  wire [31:0] res = lui ? immu : auipc ? pc + immu : (jal || jalr) ? pc4 : csr ? csr_q : alu;
  wire wr_ex = st == EXEC && known && (lui | auipc | jal | jalr | opi | opr | csr), wr_mem = st == MEM && ready && ld;
  integer i;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) for (i = 1; i < 32; i = i + 1) x[i] <= 32'd0;
    else if (rd != 0 && (wr_ex || wr_mem)) x[rd] <= wr_mem ? lv : res;

  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin st <= FETCH; pc <= 0; ir <= 32'h13; a <= 0; b <= 0; mepc <= 0; in_irq <= 1'b0; irq_en <= 1'b0; halted <= 1'b0; end
    else case (st)
      FETCH:
        if (take_irq) begin mepc <= pc; pc <= 32'h10; in_irq <= 1'b1; end
        else if (ready) begin
          ir <= rdata; st <= EXEC;
          a <= (rdata[19:15] == 0) ? 32'd0 : x[rdata[19:15]];
          b <= (rdata[24:20] == 0) ? 32'd0 : x[rdata[24:20]];
        end
      EXEC:
        if (!known) begin st <= STOP; halted <= 1'b1; end
        else begin
          st <= (ld || sto) ? MEM : FETCH;
          if (jal) pc <= pc + immj;
          else if (jalr) pc <= {ea[31:1], 1'b0};
          else if (br && take) pc <= pc + immb;
          else if (mret) begin pc <= mepc; in_irq <= 1'b0; end
          else pc <= pc4;
          if (csr && ir[31:20] == 12'h304) irq_en <= csr_d[0];
          if (csr && ir[31:20] == 12'h341) mepc <= csr_d;
        end
      MEM: if (ready) st <= FETCH;
      default: st <= STOP;
    endcase
endmodule
