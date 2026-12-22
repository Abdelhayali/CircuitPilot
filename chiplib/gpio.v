// 8 general-purpose pins: direction, output, input through two flip-flops, and an interrupt on any chosen edge.
module gpio (
  input  wire       clk, input wire rst_n,
  input  wire       we, input wire [2:0] addr, input wire [7:0] wdata, output reg [7:0] rdata,
  input  wire [7:0] pin_i, output reg [7:0] pin_o, output reg [7:0] pin_oe, output wire irq
);
  // 0 output, 1 direction (1 = output), 2 input (read), 3 interrupt on rising edge, 4 on falling edge, 5 flags (write 1 to clear)
  reg [7:0] s1, s2, s3, rise, fall, flag;
  assign irq = |flag;
  wire [7:0] ev = (s2 & ~s3 & rise) | (~s2 & s3 & fall);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s1 <= 0; s2 <= 0; s3 <= 0; rise <= 0; fall <= 0; flag <= 0; pin_o <= 0; pin_oe <= 0; end
    else begin
      s1 <= pin_i; s2 <= s1; s3 <= s2;
      flag <= (flag & ~((we && addr == 3'd5) ? wdata : 8'd0)) | ev;
      if (we) case (addr) 3'd0: pin_o <= wdata; 3'd1: pin_oe <= wdata; 3'd3: rise <= wdata; 3'd4: fall <= wdata; default: ; endcase
    end
  always @* case (addr) 3'd0: rdata = pin_o; 3'd1: rdata = pin_oe; 3'd2: rdata = s2; 3'd3: rdata = rise; 3'd4: rdata = fall; 3'd5: rdata = flag; default: rdata = 8'd0; endcase
endmodule
