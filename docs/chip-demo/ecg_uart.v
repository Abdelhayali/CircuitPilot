// ECG to UART: the ECG amplifier and the ramp ADC are analog blocks; this logic measures the ramp time
// (8 bits, 500 samples a second with a 1 MHz clock) and sends every sample as one byte at 9600 baud.
module ecg_uart (
    input  wire clk,        // 1 MHz
    input  wire rst_n,
    output wire tx,         // UART, 9600 baud, 8N1
    inout  wire inp,        // electrode +
    inout  wire inn,        // electrode -
    inout  wire vref,       // 0.45 V reference of the amplifier
    inout  wire ib_amp,     // amplifier bias current (0.5 uA to ground)
    inout  wire ib_adc,     // ADC bias current (1 uA to ground)
    inout  wire avdd,       // analog supply, 1.2 V
    inout  wire avss,       // analog ground
    inout  wire aout        // amplified ECG (to watch it)
);
    wire       cmp, ramp_rst, valid;
    wire [7:0] code;

    ecg_amp  u_ecg_amp  (.inp(inp), .inn(inn), .out(aout), .vdd(avdd), .vss(avss), .vref(vref), .ibias(ib_amp));
    ramp_adc u_ramp_adc (.vin(aout), .rst(ramp_rst), .cmp(cmp), .vdd(avdd), .vss(avss), .ibias(ib_adc));

    adc_ctrl u_ctrl (.clk(clk), .rst_n(rst_n), .cmp(cmp), .ramp_rst(ramp_rst), .code(code), .valid(valid));
    uart_tx  u_tx   (.clk(clk), .rst_n(rst_n), .start(valid), .data(code), .tx(tx));
endmodule

// one conversion every 2000 clocks: empty the ramp capacitor, then count until the comparator trips
module adc_ctrl (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       cmp,
    output reg        ramp_rst,
    output reg  [7:0] code,
    output reg        valid
);
    reg [10:0] t;
    reg        c1, c2, done;
    wire [10:0] n = t - 11'd18;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            t <= 11'd0; ramp_rst <= 1'b1; code <= 8'd0; valid <= 1'b0; c1 <= 1'b0; c2 <= 1'b0; done <= 1'b0;
        end else begin
            c1 <= cmp; c2 <= c1;                       // the comparator is not in step with the clock
            valid <= 1'b0;
            t <= (t == 11'd1999) ? 11'd0 : t + 11'd1;
            if (t < 11'd16) begin
                ramp_rst <= 1'b1; done <= 1'b0;
            end else begin
                ramp_rst <= 1'b0;
                if (!done && t >= 11'd18) begin
                    if (c2 || t == 11'd273) begin        // tripped, or the input is above the range
                        code <= c2 ? n[7:0] : 8'hFF; done <= 1'b1; valid <= 1'b1;
                    end
                end
            end
        end
    end
endmodule

// UART transmitter: 1 start bit, 8 data bits (low bit first), 1 stop bit; 104 clocks a bit
module uart_tx (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       start,
    input  wire [7:0] data,
    output reg        tx
);
    reg [9:0] sh;
    reg [6:0] div;
    reg [3:0] bitn;
    reg       run;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            tx <= 1'b1; sh <= 10'h3FF; div <= 7'd0; bitn <= 4'd0; run <= 1'b0;
        end else if (!run) begin
            tx <= 1'b1;
            if (start) begin sh <= {1'b1, data, 1'b0}; div <= 7'd0; bitn <= 4'd0; run <= 1'b1; end
        end else begin
            tx <= sh[0];
            if (div == 7'd103) begin
                div <= 7'd0; sh <= {1'b1, sh[9:1]};
                if (bitn == 4'd9) run <= 1'b0; else bitn <= bitn + 4'd1;
            end else div <= div + 7'd1;
        end
    end
endmodule
