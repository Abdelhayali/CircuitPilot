// Digital half of a VCO-based ADC: counts the edges of the analog block vco_ring during a fixed time. The count follows the control voltage.
// The oscillator may be faster than clk: its count crosses in Gray code. gate: length of the measurement in clocks.
module vco_adc (input wire clk, input wire rst_n, input wire vco, input wire [15:0] gate, output reg [15:0] data, output reg valid);
  reg [7:0] b, g; wire [7:0] bn = b + 8'd1;
  always @(posedge vco or negedge rst_n) if (!rst_n) begin b <= 0; g <= 0; end else begin b <= bn; g <= bn ^ (bn >> 1); end
  reg [7:0] s1, s2, old; reg [15:0] n, sum; reg [7:0] v; integer i;
  always @* begin v[7] = s2[7]; for (i = 6; i >= 0; i = i - 1) v[i] = v[i+1] ^ s2[i]; end
  wire [7:0] step = v - old;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s1 <= 0; s2 <= 0; old <= 0; n <= 0; sum <= 0; data <= 0; valid <= 1'b0; end
    else begin s1 <= g; s2 <= s1; old <= v; valid <= 1'b0; if (n == gate) begin n <= 0; data <= sum + {8'd0, step}; sum <= 0; valid <= 1'b1; end else begin n <= n + 16'd1; sum <= sum + {8'd0, step}; end end
endmodule
