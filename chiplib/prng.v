// Pseudo-random numbers: a shift register with feedback, 32 bits, repeats after 4 294 967 295 steps. For tests, dither and noise, not for secret keys.
module prng (input wire clk, input wire rst_n, input wire load, input wire [31:0] seed, input wire en, output reg [31:0] q);
  always @(posedge clk or negedge rst_n) if (!rst_n) q <= 32'h1; else if (load) q <= (seed == 0) ? 32'h1 : seed; else if (en) q <= {1'b0, q[31:1]} ^ (32'h80200003 & {32{q[0]}});
endmodule
