// Four PWM outputs with one shared 12-bit period. A new duty value is taken over at the start of a period, so there are no glitches.
module pwm4 (
  input  wire        clk, input wire rst_n, input wire en,
  input  wire [11:0] period,                                  // the period is period + 1 clocks
  input  wire [11:0] duty0, input wire [11:0] duty1, input wire [11:0] duty2, input wire [11:0] duty3,
  output reg  [3:0]  pwm, output wire tick                    // tick: the last clock of a period
);
  reg [11:0] n, d0, d1, d2, d3;
  assign tick = en && (n >= period);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin n <= 0; d0 <= 0; d1 <= 0; d2 <= 0; d3 <= 0; pwm <= 0; end
    else begin
      n <= (!en || tick) ? 12'd0 : n + 12'd1;
      if (!en || tick) begin d0 <= duty0; d1 <= duty1; d2 <= duty2; d3 <= duty3; end
      pwm <= en ? {n < d3, n < d2, n < d1, n < d0} : 4'd0;
    end
endmodule
