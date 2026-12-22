// Cleans the signal of a push button: 2 flip-flops, then a change counts only after it was stable for `hold` clocks.
module debounce (
  input  wire clk, input wire rst_n, input wire [19:0] hold, input wire button,
  output reg  level, output reg pressed, output reg released
);
  reg s1, s2; reg [19:0] n;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s1 <= 1'b0; s2 <= 1'b0; n <= 0; level <= 1'b0; pressed <= 1'b0; released <= 1'b0; end
    else begin
      s1 <= button; s2 <= s1; pressed <= 1'b0; released <= 1'b0;
      if (s2 == level) n <= 0;
      else if (n == hold) begin level <= s2; pressed <= s2; released <= ~s2; n <= 0; end
      else n <= n + 20'd1;
    end
endmodule
