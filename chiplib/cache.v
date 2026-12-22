// Direct-mapped cache: 16 lines of one 32-bit word, write-through. Sits between a processor and a slow memory (16-bit byte addresses).
// A hit answers in one clock. Both sides use the same bus as rv32i: valid, ready, wstrb.
module cache (
  input  wire        clk, input wire rst_n, input wire flush,
  input  wire        valid, input wire [15:0] addr, input wire [31:0] wdata, input wire [3:0] wstrb, output reg ready, output reg [31:0] rdata,
  output reg         m_valid, output reg [15:0] m_addr, output reg [31:0] m_wdata, output reg [3:0] m_wstrb, input wire m_ready, input wire [31:0] m_rdata
);
  reg [31:0] line [0:15]; reg [9:0] tag [0:15]; reg [15:0] v;
  wire [3:0] ix = addr[5:2]; wire hit = v[ix] && tag[ix] == addr[15:6]; wire rd = (wstrb == 0);
  integer i;
  always @(posedge clk) begin
    if (m_valid && m_ready && m_wstrb == 0) begin line[ix] <= m_rdata; tag[ix] <= addr[15:6]; end
    else if (m_valid && m_ready && hit) for (i = 0; i < 4; i = i + 1) if (m_wstrb[i]) line[ix][i*8 +: 8] <= m_wdata[i*8 +: 8];
  end
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin v <= 0; ready <= 1'b0; rdata <= 0; m_valid <= 1'b0; m_addr <= 0; m_wdata <= 0; m_wstrb <= 0; end
    else begin
      ready <= 1'b0;
      if (flush) v <= 0;
      if (m_valid) begin
        if (m_ready) begin m_valid <= 1'b0; ready <= 1'b1; rdata <= m_rdata; if (m_wstrb == 0 && !flush) v[ix] <= 1'b1; end
      end
      else if (valid && !ready) begin
        if (rd && hit) begin ready <= 1'b1; rdata <= line[ix]; end
        else begin m_valid <= 1'b1; m_addr <= addr; m_wdata <= wdata; m_wstrb <= wstrb; end
      end
    end
endmodule
