# Hardware

Every till is set up in the back office: System, Tills and devices. Changes reach the till the next time someone signs in.

## Barcode scanners

USB or Bluetooth scanners in keyboard mode, sending Enter after each code (the factory default on Honeywell, Zebra, Datalogic, Newland and most low-cost scanners). Nothing to install. Several scanners on one till work at the same time, for example a handheld and a flatbed.

The till tells a scan from typing by speed, so a scan is caught even when the cursor is not in the scan box. Type `3*` before a scan to sell three.

## Weighing scales

Label-printing scales (CAS, DIGI, Mettler Toledo, ACLAS) print an EAN-13 barcode holding the item's PLU code and the weight or price. Defaults:

```
20 12345 01250 C   prefix 20-29, 5-digit PLU, 5-digit weight in grams, check digit
```

Set each loose item's Scale PLU code in the product form and tick "Sold by weight". If your scale prints price instead of weight, or uses other lengths, change Settings, Scale barcodes. Without a labelling scale, cashiers tap the item on the till and type the weight.

## Receipt printers

Any 80 mm or 58 mm thermal printer that speaks ESC/POS (Epson TM-T82/T88, Xprinter, Rongta, Sewoo, Bixolon...).

| Connection | Till setting | Notes |
|---|---|---|
| Ethernet / Wi-Fi | Network, printer IP, port 9100 | Best choice. Works from the desktop app and from a plain browser (the server prints). Give the printer a fixed IP. "Print test page" checks it. |
| USB, desktop app, raw | USB / installed printer, ESC/POS | Install the Windows driver, share the printer (Printer properties, Sharing), enter the share name. Fast, opens the drawer, ASCII text only. |
| USB, desktop app, driver | USB / installed printer, Driver / HTML | Uses the Windows driver. Prints Sinhala and Tamil product names and a logo. Set the drawer to open in the driver settings. |
| Browser | Browser print dialog | No set-up; the cashier confirms each print unless Chrome runs with `--kiosk-printing`. |

The receipt carries the bill number as a barcode, so returns start with a scan.

## Cash drawer

Plug the drawer's RJ11 cable into the receipt printer. Tick "Cash drawer connected to the receipt printer". It opens on cash sales, cash refunds, pay ins and outs, and from the Open drawer button.

## Label printers

| Printer | Language setting |
|---|---|
| Zebra (ZD220, ZD421, GK420...) | ZPL |
| TSC, Xprinter XP-360B / 420B, Godex in TSPL mode | TSPL |
| Any printer with A4 sticker sheets | Driver / HTML, then tick "A4 sticker sheet" when printing |

Label sizes, DPI and what is printed (shop name, price, MRP, barcode) are under Settings, Labels. Print from back office, Labels & barcodes; load all items of a goods receipt (GRN) in one go.

Products without a maker barcode get an in-store EAN-13 (prefix 29 by default) so they can be labelled and scanned.

## Customer display

A second monitor on the till PC. Tick "Customer display" for the till and set `"customerDisplay": true` in the till app config to open it at start, or use the Customer screen button. It shows items, the total and change.

## Network

- Tills, printers and the branch server on the same wired network where possible. Use fixed IPs (router DHCP reservations).
- A small UPS on the branch server and network switch keeps tills selling through short power cuts.
