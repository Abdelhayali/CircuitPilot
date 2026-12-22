// First-in first-out buffer, 16 bytes, one clock. rdata shows the oldest byte while empty is low; rd removes it.
module fifo (
  input  wire clk, input wire rst_n,
  input  wire wr, input wire [7:0] wdata, output wire full,
  input  wire rd, output wire [7:0] rdata, output wire empty, output wire [4:0] level
);
  reg [7:0] m [0:15]; reg [4:0] w, r;
  assign level = w - r, empty = (w == r), full = level[4], rdata = m[r[3:0]];
  always @(posedge clk) if (wr && !full) m[w[3:0]] <= wdata;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin w <= 0; r <= 0; end
    else begin if (wr && !full) w <= w + 5'd1; if (rd && !empty) r <= r + 5'd1; end
endmodule
