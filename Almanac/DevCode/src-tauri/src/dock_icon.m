#import <AppKit/AppKit.h>
#include <stdint.h>
#include <string.h>

int almanac_dock_apply_icon(const uint8_t *rgba, uint32_t side) {
    @autoreleasepool {
        if (![NSThread isMainThread] || !NSApp || side != 256) return 0;
        if (!rgba) {
            NSApp.applicationIconImage = nil;
            return 1;
        }
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
            pixelsWide:side pixelsHigh:side bitsPerSample:8 samplesPerPixel:4
            hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace
            bitmapFormat:NSBitmapFormatAlphaNonpremultiplied
            bytesPerRow:side * 4 bitsPerPixel:32];
        if (!rep.bitmapData) return 0;
        memcpy(rep.bitmapData, rgba, side * side * 4);
        NSImage *image = [[NSImage alloc] initWithSize:NSMakeSize(side, side)];
        [image addRepresentation:rep];
        NSApp.applicationIconImage = image;
        return 1;
    }
}
