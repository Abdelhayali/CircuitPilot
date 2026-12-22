// Shares one resource between four users in turn (round robin): nobody waits longer than three others. The grant stays until the request ends.
module arbiter4 (input wire clk, input wire rst_n, input wire [3:0] req, output reg [3:0] grant);
  reg [1:0] last; reg [3:0] nx; integer i; reg [1:0] k;
  always @* begin nx = 4'd0; for (i = 4; i >= 1; i = i - 1) begin k = last + i[1:0]; if (req[k]) nx = 4'd1 << k; end end
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin last <= 2'd3; grant <= 4'd0; end
    else if ((grant & req) == 0) begin grant <= nx; if (nx != 0) last <= {nx[3] | nx[2], nx[3] | nx[1]}; end
endmodule
