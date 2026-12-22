// Neural network accelerator for small fully connected networks (sensors, gestures, heart beats). Signed 8-bit numbers.
// It computes one layer per start: out[j] = clip((bias[j] + sum(w[j][i] * in[i])) >> shift), with ReLU if wanted. 4 products per clock.
// Two memories are filled through the write port: activations (16 words of 4 bytes) and weights (64 words of 4 bytes).
// Weights of a layer, from w_base on: for each output one word with the bias (32 bits), then n_in / 4 words of weights.
// Run the layers one after the other: the output of one is the input of the next.
module nn_accel (
  input  wire        clk, input wire rst_n,
  input  wire        we, input wire [6:0] waddr, input wire [31:0] wdata,           // waddr[6] = 1: weights, 0: activations
  input  wire        start, input wire [3:0] in_base, input wire [3:0] out_base, input wire [5:0] w_base,
  input  wire [2:0]  n_in_words, input wire [4:0] n_out, input wire [4:0] shift, input wire relu,   // n_in_words: inputs / 4 (1..7)
  output wire        busy, output reg done,
  input  wire [3:0]  raddr, output wire [31:0] rdata,                               // reads the activations
  output reg  [4:0]  best                                                            // the output with the highest value: the class
);
  reg [31:0] act [0:15], wt [0:63];
  reg [1:0] st; reg [5:0] wp; reg [2:0] i; reg [4:0] j; reg signed [31:0] acc; reg signed [7:0] top;
  localparam IDLE = 2'd0, BIAS = 2'd1, SUM = 2'd2, STORE = 2'd3;
  assign busy = (st != IDLE), rdata = act[raddr];
  wire [31:0] w = wt[wp], a = act[in_base + {1'b0, i}];
  wire signed [15:0] p0 = $signed(a[7:0]) * $signed(w[7:0]), p1 = $signed(a[15:8]) * $signed(w[15:8]), p2 = $signed(a[23:16]) * $signed(w[23:16]), p3 = $signed(a[31:24]) * $signed(w[31:24]);
  wire signed [31:0] sum = p0 + p1 + p2 + p3;
  wire signed [31:0] sh = acc >>> shift;
  wire signed [7:0] y = (relu && sh < 0) ? 8'sd0 : (sh > 127) ? 8'sd127 : (sh < -128) ? -8'sd128 : sh[7:0];
  wire [3:0] oa = out_base + {2'b00, j[3:2]};
  always @(posedge clk) begin
    if (we && waddr[6]) wt[waddr[5:0]] <= wdata;
    if (st == STORE) act[oa][{j[1:0], 3'b000} +: 8] <= y; else if (we && !waddr[6]) act[waddr[3:0]] <= wdata;
  end
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin st <= IDLE; wp <= 0; i <= 0; j <= 0; acc <= 0; done <= 1'b0; best <= 0; top <= 0; end
    else begin
      done <= 1'b0;
      case (st)
        IDLE:  if (start) begin st <= BIAS; wp <= w_base; j <= 0; end
        BIAS:  begin acc <= w; wp <= wp + 6'd1; i <= 0; st <= SUM; end
        SUM:   begin acc <= acc + sum; wp <= wp + 6'd1; i <= i + 3'd1; if (i + 3'd1 == n_in_words) st <= STORE; end
        STORE: begin if (j == 0 || y > top) begin top <= y; best <= j; end j <= j + 5'd1; if (j + 5'd1 == n_out) begin st <= IDLE; done <= 1'b1; end else st <= BIAS; end
      endcase
    end
endmodule
