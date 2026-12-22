// The program of the microcontroller, one word per line. This demo prints Hi and answers every byte with the next one.
module rv_rom (input wire [5:0] addr, output reg [31:0] q);
  always @* case (addr)
    6'd0: q = 32'h02c0006f;   // j main
    6'd4: q = 32'h00004e37;   // irq: lui  x28, 4          # timer
    6'd5: q = 32'h00300e93;   // li   x29, 3
    6'd6: q = 32'h01de2423;   // sw   x29, 8(x28)     # clear the flag, stay on
    6'd7: q = 32'h001f0f13;   // addi x30, x30, 1
    6'd8: q = 32'h00002e37;   // lui  x28, 2
    6'd9: q = 32'h01ee2023;   // sw   x30, 0(x28)     # show the count on the pins
    6'd10: q = 32'h30200073;   // mret
    6'd11: q = 32'h000032b7;   // main: lui  x5, 3           # UART
    6'd12: q = 32'h02000313;   // li   x6, 32          # clock / baud rate
    6'd13: q = 32'h0062a423;   // sw   x6, 8(x5)
    6'd14: q = 32'h000023b7;   // lui  x7, 2           # GPIO
    6'd15: q = 32'h0ff00313;   // li   x6, 255
    6'd16: q = 32'h0063a223;   // sw   x6, 4(x7)       # all pins are outputs
    6'd17: q = 32'h00004437;   // lui  x8, 4           # timer
    6'd18: q = 32'h1f300313;   // li   x6, 499
    6'd19: q = 32'h00642223;   // sw   x6, 4(x8)       # every 500 clocks
    6'd20: q = 32'h00100313;   // li   x6, 1
    6'd21: q = 32'h00642423;   // sw   x6, 8(x8)
    6'd22: q = 32'h3040d073;   // csrwi 0x304, 1       # interrupts on
    6'd23: q = 32'h000014b7;   // lui  x9, 1           # RAM
    6'd24: q = 32'h04800513;   // li   x10, 72         # H
    6'd25: q = 32'h030000ef;   // jal  x1, putc
    6'd26: q = 32'h06900513;   // li   x10, 105        # i
    6'd27: q = 32'h028000ef;   // jal  x1, putc
    6'd28: q = 32'h0042a583;   // loop: lw   x11, 4(x5)
    6'd29: q = 32'h0025f593;   // andi x11, x11, 2     # a byte received?
    6'd30: q = 32'hfe058ce3;   // beq  x11, x0, loop
    6'd31: q = 32'h0002a503;   // lw   x10, 0(x5)
    6'd32: q = 32'h00a4a023;   // sw   x10, 0(x9)      # through the RAM
    6'd33: q = 32'h0004a503;   // lw   x10, 0(x9)
    6'd34: q = 32'h00150513;   // addi x10, x10, 1
    6'd35: q = 32'h008000ef;   // jal  x1, putc
    6'd36: q = 32'hfe1ff06f;   // j    loop
    6'd37: q = 32'h0042a603;   // putc: lw   x12, 4(x5)
    6'd38: q = 32'h00167613;   // andi x12, x12, 1     # still sending?
    6'd39: q = 32'hfe061ce3;   // bne  x12, x0, putc
    6'd40: q = 32'h00a2a023;   // sw   x10, 0(x5)
    6'd41: q = 32'h00008067;   // ret
    default: q = 32'h00100073;   // ebreak: stop
  endcase
endmodule
