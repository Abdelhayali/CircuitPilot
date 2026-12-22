// SPI master: 8 bits per transfer, highest bit first, all four modes. sclk = clk / (2 x (div + 1)).
// Keep `hold` high to hold cs_n low over several bytes.
module spi_master (
  input  wire       clk, input wire rst_n,
  input  wire [7:0] div, input wire cpol, input wire cpha,
  input  wire [7:0] tx_data, input wire start, input wire hold,
  output reg  [7:0] rx_data, output reg done, output wire busy,
  output wire       sclk, output wire mosi, input wire miso, output reg cs_n
);
  reg [7:0] cnt, sh; reg [4:0] edges; reg ck, bit_in, run;
  assign busy = run;
  assign sclk = ck ^ cpol;
  assign mosi = sh[7];
  wire lead = ~edges[0];                                     // even edges lead, odd edges trail
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin cnt <= 0; sh <= 0; edges <= 0; ck <= 1'b0; bit_in <= 1'b0; run <= 1'b0; rx_data <= 0; done <= 1'b0; cs_n <= 1'b1; end
    else begin
      done <= 1'b0;
      if (!run) begin
        if (start) begin run <= 1'b1; cs_n <= 1'b0; sh <= tx_data; edges <= 0; cnt <= div; end
        else if (!hold) cs_n <= 1'b1;
      end
      else if (cnt != 0) cnt <= cnt - 8'd1;
      else begin
        cnt <= div;
        if (edges == 5'd16) begin run <= 1'b0; done <= 1'b1; rx_data <= cpha ? {sh[6:0], bit_in} : sh; if (!hold) cs_n <= 1'b1; end
        else begin
          ck <= ~ck; edges <= edges + 5'd1;
          if (lead ^ cpha) bit_in <= miso;                   // sample
          else if (!(cpha && edges == 0)) sh <= {sh[6:0], bit_in};   // shift; in modes 1 and 3 the first edge only shows the first bit
        end
      end
    end
endmodule
