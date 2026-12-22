// Memory of 64 words of 32 bits with one port and a write mask per byte. Data appears one clock after the address.
// It is built from flip-flops: fine up to a few kilobits. Larger memories need an SRAM macro of the process.
module ram_sp (
  input  wire        clk, input wire en, input wire [3:0] we, input wire [5:0] addr,
  input  wire [31:0] wdata, output reg [31:0] rdata
);
  reg [31:0] m [0:63];
  integer i;
  always @(posedge clk) if (en) begin
    for (i = 0; i < 4; i = i + 1) if (we[i]) m[addr][i*8 +: 8] <= wdata[i*8 +: 8];
    rdata <= m[addr];
  end
endmodule
