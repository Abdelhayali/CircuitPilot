// 32-bit timer with a prescaler, one compare value, an interrupt flag and an input capture.
module timer32 (
  input  wire        clk, input wire rst_n,
  input  wire        en, input wire repeat_on, input wire [7:0] prescale, input wire [31:0] compare,
  input  wire        clear, input wire irq_ack, input wire capture_pin,
  output reg  [31:0] count, output reg irq, output reg [31:0] captured, output reg capture_flag
);
  reg [7:0] pre; reg [2:0] cp;
  wire step = en && (pre == prescale), hit = step && (count == compare);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin pre <= 0; count <= 0; irq <= 1'b0; captured <= 0; capture_flag <= 1'b0; cp <= 0; end
    else begin
      cp <= {cp[1:0], capture_pin};
      if (clear) begin pre <= 0; count <= 0; end
      else if (en) begin pre <= step ? 8'd0 : pre + 8'd1; if (step) count <= (hit && repeat_on) ? 32'd0 : count + 32'd1; end
      if (hit) irq <= 1'b1; else if (irq_ack) irq <= 1'b0;
      if (cp[2:1] == 2'b01) begin captured <= count; capture_flag <= 1'b1; end else if (irq_ack) capture_flag <= 1'b0;
    end
endmodule
