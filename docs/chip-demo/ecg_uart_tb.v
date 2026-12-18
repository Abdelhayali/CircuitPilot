`timescale 1ns/1ps
// Testbench: simple models stand in for the two analog blocks (the ramp ADC trips after a time set by the
// "voltage" v_mv), then the bytes on tx are read back like a UART receiver would and compared.
module ecg_amp (inout wire inp, inout wire inn, inout wire out, inout wire vdd, inout wire vss, inout wire vref, inout wire ibias);
endmodule

module ramp_adc (inout wire vin, input wire rst, output reg cmp, inout wire vdd, inout wire vss, inout wire ibias);
    integer v_mv = 400;                          // the input voltage, set by the testbench
    // the simulated block: 247 counts per volt, 1 count = 1 us
    always @(negedge rst) begin cmp = 1'b0; #(v_mv * 247) cmp = 1'b1; end
    always @(posedge rst) cmp = 1'b0;
    initial cmp = 1'b0;
endmodule

module ecg_uart_tb;
    reg clk = 0, rst_n = 0;
    wire tx, inp, inn, vref, ib_amp, ib_adc, avdd, avss, aout;
    ecg_uart dut (.clk(clk), .rst_n(rst_n), .tx(tx), .inp(inp), .inn(inn), .vref(vref), .ib_amp(ib_amp), .ib_adc(ib_adc), .avdd(avdd), .avss(avss), .aout(aout));
    always #500 clk = ~clk;                      // 1 MHz

    reg [7:0] got; integer i, fails = 0, n = 0;
    task read_byte; begin
        @(negedge tx); #(52000);                 // middle of the start bit
        for (i = 0; i < 8; i = i + 1) begin #(104000) got[i] = tx; end
        #(104000);
        if (tx !== 1'b1) begin $display("FAIL: no stop bit"); fails = fails + 1; end
    end endtask
    task check(input integer mv, input integer want); begin
        dut.u_ramp_adc.v_mv = mv;
        read_byte;                               // the conversion that was running: skip it
        read_byte;
        n = n + 1;
        if (got >= want - 2 && got <= want + 2) $display("PASS: %0d mV -> code %0d (expected about %0d)", mv, got, want);
        else begin $display("FAIL: %0d mV -> code %0d, expected about %0d", mv, got, want); fails = fails + 1; end
    end endtask

    initial begin
        $dumpfile("waves.vcd"); $dumpvars(0, ecg_uart_tb);
        #3000 rst_n = 1;
        check(200, 49);
        check(400, 99);
        check(600, 148);
        check(1100, 255);                        // above the range: the largest code
        if (fails == 0) $display("PASS: %0d samples sent over UART at 9600 baud", n);
        else $display("FAIL: %0d of %0d samples wrong", fails, n);
        $finish;
    end
endmodule
