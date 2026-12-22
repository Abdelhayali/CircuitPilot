// Memory of 64 words of 8 bits with a write port and a read port that work at the same time, each with its own clock.
module ram_dp (
  input  wire wclk, input wire we, input wire [5:0] waddr, input wire [7:0] wdata,
  input  wire rclk, input wire re, input wire [5:0] raddr, output reg [7:0] rdata
);
  reg [7:0] m [0:63];
  always @(posedge wclk) if (we) m[waddr] <= wdata;
  always @(posedge rclk) if (re) rdata <= m[raddr];
endmodule
