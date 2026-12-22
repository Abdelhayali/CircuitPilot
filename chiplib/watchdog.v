// Watchdog: resets the system when the software stops calling. It must write 0x55 and then 0xAA before the time runs out.
module watchdog (
  input  wire       clk, input wire rst_n, input wire en, input wire [23:0] timeout,
  input  wire       we, input wire [7:0] wdata,
  output reg        sys_rst_n, output reg bitten              // bitten stays high: the last reset came from the watchdog
);
  reg [23:0] n; reg armed; reg [4:0] hold;
  wire kick = we && armed && (wdata == 8'haa);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin n <= 0; armed <= 1'b0; hold <= 0; sys_rst_n <= 1'b1; bitten <= 1'b0; end
    else begin
      if (we) armed <= (wdata == 8'h55);
      if (hold != 0) begin hold <= hold - 5'd1; n <= 0; sys_rst_n <= (hold == 5'd1); end
      else if (!en || kick) n <= 0;
      else if (n == timeout) begin hold <= 5'd16; sys_rst_n <= 1'b0; bitten <= 1'b1; end
      else n <= n + 24'd1;
    end
endmodule
