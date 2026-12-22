// Frequency-locked loop: holds a digitally controlled ring oscillator (analog block dco_ring) at a wanted frequency.
// It counts the oscillator's edges during `gate` reference clocks and changes `code` until the count is `target`:
//   target = gate x wanted frequency / reference frequency, for example 100 clocks of 10 MHz and 140 MHz: 1400.
// First the six bits are found one by one (7 measurements), then the loop follows temperature and supply in single steps.
module fll (
  input  wire clk, input wire rst_n, input wire en, input wire osc,
  input  wire [15:0] gate, input wire [15:0] target, input wire [7:0] tolerance,     // tolerance: accepted difference of the count
  output reg  [5:0] code, output reg locked, output reg [15:0] count, output reg valid, output wire osc_en
);
  assign osc_en = en;
  // the edge counter runs from the oscillator; its value crosses to clk in Gray code. The oscillator may be up to 100 times faster than clk.
  reg [7:0] b, g; wire [7:0] bn = b + 8'd1;
  always @(posedge osc or negedge rst_n) if (!rst_n) begin b <= 0; g <= 0; end else begin b <= bn; g <= bn ^ (bn >> 1); end
  reg [7:0] s1, s2, old; reg [7:0] v; integer i;
  always @* begin v[7] = s2[7]; for (i = 6; i >= 0; i = i - 1) v[i] = v[i+1] ^ s2[i]; end
  wire [7:0] step = v - old;

  reg [15:0] n, sum; reg [2:0] wait_n; reg [2:0] k; reg search, ok1;                 // wait_n: time to settle after a new code
  wire [15:0] total = sum + {8'd0, step};
  wire [16:0] hi = {1'b0, target} + {9'd0, tolerance}, lo = {1'b0, total} + {9'd0, tolerance};
  wire fast = ({1'b0, total} > hi), slow = (lo < {1'b0, target});
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s1 <= 0; s2 <= 0; old <= 0; n <= 0; sum <= 0; wait_n <= 3'd7; k <= 3'd5; search <= 1'b1; ok1 <= 1'b0; code <= 6'd32; locked <= 1'b0; count <= 0; valid <= 1'b0; end
    else begin
      s1 <= g; s2 <= s1; old <= v; valid <= 1'b0;
      if (!en) begin n <= 0; sum <= 0; wait_n <= 3'd7; k <= 3'd5; search <= 1'b1; ok1 <= 1'b0; code <= 6'd32; locked <= 1'b0; end
      else if (wait_n != 0) begin wait_n <= wait_n - 3'd1; n <= 16'd1; sum <= 0; end
      else if (n != gate) begin n <= n + 16'd1; sum <= total; end
      else begin
        n <= 16'd1; sum <= 0; count <= total; valid <= 1'b1;
        if (search) begin
          if (total > target) code[k] <= 1'b0;
          if (k == 0) search <= 1'b0; else begin code[k - 3'd1] <= 1'b1; k <= k - 3'd1; end
          wait_n <= 3'd7;
        end
        else begin
          if (fast && code != 6'd0) begin code <= code - 6'd1; wait_n <= 3'd7; end
          if (slow && code != 6'd63) begin code <= code + 6'd1; wait_n <= 3'd7; end
          ok1 <= !fast && !slow; locked <= ok1 && !fast && !slow;
        end
      end
    end
endmodule
