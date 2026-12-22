// CIC decimator of third order: turns the bit stream of a sigma-delta modulator into numbers, 1 result per 64 bits, about 12 good bits. No multipliers.
module cic (input wire clk, input wire rst_n, input wire en, input wire bit_in, output reg [18:0] data, output reg valid);   // full scale 262144
  reg [18:0] i1, i2, i3, d1, d2, d3; reg [5:0] n;
  wire [18:0] c1 = i3 - d1, c2 = c1 - d2, c3 = c2 - d3;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin i1 <= 0; i2 <= 0; i3 <= 0; d1 <= 0; d2 <= 0; d3 <= 0; n <= 0; data <= 0; valid <= 1'b0; end
    else begin
      valid <= 1'b0;
      if (en) begin
        i1 <= i1 + {18'd0, bit_in}; i2 <= i2 + i1; i3 <= i3 + i2; n <= n + 6'd1;
        if (&n) begin d1 <= i3; d2 <= c1; d3 <= c2; data <= c3; valid <= 1'b1; end
      end
    end
endmodule
