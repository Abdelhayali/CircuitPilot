// I2C master: one byte per command. The bus speed is about clk / (4 x (div + 1)); 50 MHz and div = 124 give 100 kHz.
// Commands: 0 start (also a repeated start), 1 write tx_data (then read `nack`), 2 read (sends ACK when ack_in = 1), 3 stop.
// The two bus wires are open drain: *_oe = 1 pulls the wire low. A slave may hold scl low (clock stretching).
module i2c_master (
  input  wire       clk, input wire rst_n, input wire [9:0] div,
  input  wire [1:0] cmd, input wire go, input wire [7:0] tx_data, input wire ack_in,
  output reg  [7:0] rx_data, output reg nack, output reg done, output wire busy,
  output reg        scl_oe, input wire scl_i, output reg sda_oe, input wire sda_i
);
  reg [9:0] cnt; reg [1:0] q; reg [3:0] n; reg [8:0] sh; reg [1:0] c; reg run; reg [1:0] sd, sc;
  assign busy = run;
  wire stretched = (q == 2'd2) && !sc[1];                     // the slave holds scl low
  wire bitcmd = (c == 2'd1 || c == 2'd2);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin cnt <= 0; q <= 0; n <= 0; sh <= 0; c <= 0; run <= 1'b0; rx_data <= 0; nack <= 1'b0; done <= 1'b0; scl_oe <= 1'b0; sda_oe <= 1'b0; sd <= 2'b11; sc <= 2'b11; end
    else begin
      done <= 1'b0; sd <= {sd[0], sda_i}; sc <= {sc[0], scl_i};
      if (!run) begin
        if (go) begin run <= 1'b1; c <= cmd; q <= 0; n <= 0; cnt <= div; sh <= (cmd == 2'd1) ? {tx_data, 1'b1} : {8'hff, ~ack_in}; end
      end
      else if (cnt != 0) cnt <= cnt - 10'd1;
      else if (!stretched) begin
        cnt <= div; q <= q + 2'd1;
        case (q)
          2'd0: sda_oe <= bitcmd ? ~sh[8] : (c == 2'd3);      // data changes while scl is low
          2'd1: scl_oe <= 1'b0;                               // scl up
          2'd2: begin if (bitcmd) sh <= {sh[7:0], sd[1]}; else sda_oe <= (c == 2'd0); end   // sample, or start / stop edge
          2'd3: begin
            if (c != 2'd3) scl_oe <= 1'b1;                    // scl down; the bus stays free after a stop
            n <= n + 4'd1;
            if (!bitcmd || n == 4'd8) begin run <= 1'b0; done <= 1'b1; if (bitcmd) begin rx_data <= sh[8:1]; nack <= sh[0]; end end
          end
        endcase
      end
    end
endmodule
