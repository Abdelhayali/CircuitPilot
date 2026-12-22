// SPI slave with 16 registers of 8 bits, mode 0. First byte: bit 7 = read, bits 3..0 = address; then data bytes, the address counts up.
// The SPI signals are sampled with clk, so sclk may be at most clk / 8.
module spi_slave (
  input  wire clk, input wire rst_n,
  input  wire sclk, input wire cs_n, input wire mosi, output wire miso,
  output wire [127:0] regs                                   // register 0 in bits 7..0
);
  reg [2:0] ck; reg [1:0] cs, di; reg [2:0] n; reg [6:0] sh; reg [7:0] so; reg first, rd; reg [3:0] a; reg [7:0] r [0:15];
  wire rise = (ck[2:1] == 2'b01), fall = (ck[2:1] == 2'b10);
  wire [7:0] in = {sh, di[1]};
  assign miso = so[7];
  genvar g; generate for (g = 0; g < 16; g = g + 1) begin : o assign regs[g*8 +: 8] = r[g]; end endgenerate
  integer i;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin ck <= 0; cs <= 2'b11; di <= 0; n <= 0; sh <= 0; so <= 0; first <= 1'b1; rd <= 1'b0; a <= 0; for (i = 0; i < 16; i = i + 1) r[i] <= 0; end
    else begin
      ck <= {ck[1:0], sclk}; cs <= {cs[0], cs_n}; di <= {di[0], mosi};
      if (cs[1]) begin n <= 0; first <= 1'b1; so <= 0; end
      else begin
        if (rise) begin
          sh <= in[6:0]; n <= n + 3'd1;
          if (n == 3'd7) begin
            first <= 1'b0;
            if (first) begin rd <= in[7]; a <= in[3:0]; end
            else begin if (!rd) r[a] <= in; a <= a + 4'd1; end
          end
        end
        if (fall) so <= (n == 0) ? (rd && !first ? r[a] : 8'd0) : {so[6:0], 1'b0};
      end
    end
endmodule
