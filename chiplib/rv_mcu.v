// Microcontroller: RISC-V core (RV32I), 256 bytes of program ROM, 128 bytes of RAM, UART, 8 GPIO pins, timer with interrupt.
// Address map: 0x0000 ROM | 0x1000 RAM | 0x2000 GPIO: +0 output, +4 direction, +8 input
//   0x3000 UART: +0 write = send, read = received byte, +4 status {rx_ready, tx_busy}, +8 divider (clock / baud rate)
//   0x4000 timer: +0 count, +4 compare, +8 control {irq flag (write 1 to clear), on}
// The program is in rv_rom.v. Replace its words with the output of your compiler (riscv32-unknown-elf-gcc -march=rv32i -mabi=ilp32).
module rv_mcu (
  input  wire       clk, input wire rst_n,
  input  wire [7:0] gpio_i, output reg [7:0] gpio_o, output reg [7:0] gpio_oe,
  output wire       txd, input wire rxd, output wire halted
);
  wire v; wire [31:0] a, wd, rom_q; wire [3:0] ws; reg rdy; reg [31:0] rd; reg irq_f, ton; reg [31:0] tc, tcmp;
  rv32i cpu (.clk(clk), .rst_n(rst_n), .irq(irq_f), .valid(v), .addr(a), .wdata(wd), .wstrb(ws), .ready(rdy), .rdata(rd), .halted(halted));
  rv_rom rom (.addr(a[7:2]), .q(rom_q));

  wire go = v && !rdy, wr = go && ws != 0;                    // every transfer takes two clocks
  wire [2:0] sel = a[14:12]; wire [1:0] r = a[3:2];
  reg [31:0] ram [0:31];
  integer i;
  always @(posedge clk) if (wr && sel == 3'd1) for (i = 0; i < 4; i = i + 1) if (ws[i]) ram[a[6:2]][i*8 +: 8] <= wd[i*8 +: 8];

  reg [15:0] div; reg [7:0] rxq; reg rxr; wire tb, rxv; wire [7:0] rxd8;
  uart u (.clk(clk), .rst_n(rst_n), .div(div), .tx_data(wd[7:0]), .tx_start(wr && sel == 3'd3 && r == 2'd0), .tx_busy(tb), .txd(txd), .rxd(rxd), .rx_data(rxd8), .rx_valid(rxv), .rx_error());

  reg [7:0] g1, g2;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin rdy <= 1'b0; rd <= 0; gpio_o <= 0; gpio_oe <= 0; g1 <= 0; g2 <= 0; div <= 16'd434; rxq <= 0; rxr <= 1'b0; irq_f <= 1'b0; ton <= 1'b0; tc <= 0; tcmp <= 32'hffffffff; end
    else begin
      g1 <= gpio_i; g2 <= g1; rdy <= go;
      if (rxv) begin rxq <= rxd8; rxr <= 1'b1; end
      if (ton) begin if (tc == tcmp) begin tc <= 0; irq_f <= 1'b1; end else tc <= tc + 32'd1; end
      if (go) case (sel)
        3'd0: rd <= rom_q;
        3'd1: rd <= ram[a[6:2]];
        3'd2: rd <= {24'd0, r == 2'd0 ? gpio_o : r == 2'd1 ? gpio_oe : g2};
        3'd3: begin rd <= r == 2'd0 ? {24'd0, rxq} : r == 2'd1 ? {30'd0, rxr, tb} : {16'd0, div}; if (!wr && r == 2'd0) rxr <= 1'b0; end
        3'd4: rd <= r == 2'd0 ? tc : r == 2'd1 ? tcmp : {30'd0, irq_f, ton};
        default: rd <= 32'd0;
      endcase
      if (wr) case ({sel, r})
        5'b010_00: gpio_o <= wd[7:0];
        5'b010_01: gpio_oe <= wd[7:0];
        5'b011_10: div <= wd[15:0];
        5'b100_00: tc <= wd;
        5'b100_01: tcmp <= wd;
        5'b100_10: begin ton <= wd[0]; if (wd[1]) irq_f <= 1'b0; end
        default: ;
      endcase
    end
endmodule
