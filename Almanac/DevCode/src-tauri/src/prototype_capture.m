#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <ImageIO/ImageIO.h>

typedef void (*AlmanacCaptureCallback)(void *, const unsigned char *, size_t);

void almanac_capture_prototype(void *rawView, double x, double y,
                               double width, double height, void *context,
                               AlmanacCaptureCallback callback) {
    WKWebView *view = (__bridge WKWebView *)rawView;
    CGRect rect = CGRectIntersection(view.bounds, CGRectMake(x, y, width, height));
    if (CGRectIsEmpty(rect)) {
        callback(context, NULL, 0);
        return;
    }
    WKSnapshotConfiguration *configuration = [[WKSnapshotConfiguration alloc] init];
    configuration.rect = rect;
    [view takeSnapshotWithConfiguration:configuration completionHandler:^(NSImage *image, NSError *error) {
        NSBitmapImageRep *bitmap = image && !error ? [[NSBitmapImageRep alloc] initWithData:image.TIFFRepresentation] : nil;
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        callback(context, png.bytes, png.length);
    }];
}

// Downsample the display copy before IPC. Never re-encode the database blob.
size_t almanac_thumbnail(const unsigned char *data, size_t length, unsigned int edge,
                         unsigned char *output, size_t capacity) {
    @autoreleasepool {
        NSData *bytes = [NSData dataWithBytesNoCopy:(void *)data length:length freeWhenDone:NO];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)bytes, NULL);
        if (!source) return 0;
        NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
        size_t width = [info[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedIntegerValue];
        size_t height = [info[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedIntegerValue];
        if (!width || !height || MAX(width, height) <= edge) {
            CFRelease(source);
            return 0;
        }
        NSDictionary *opts = @{
            (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
            (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
            (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(edge)
        };
        CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)opts);
        CFRelease(source);
        if (!image) return 0;
        NSMutableData *result = [NSMutableData data];
        BOOL alpha = [info[(__bridge NSString *)kCGImagePropertyHasAlpha] boolValue];
        CGImageDestinationRef target = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)result,
            alpha ? CFSTR("public.png") : CFSTR("public.jpeg"), 1, NULL);
        if (!target) { CGImageRelease(image); return 0; }
        NSDictionary *quality = @{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.9};
        CGImageDestinationAddImage(target, image, (__bridge CFDictionaryRef)quality);
        BOOL ok = CGImageDestinationFinalize(target);
        CFRelease(target);
        CGImageRelease(image);
        if (!ok || result.length > capacity) return 0;
        memcpy(output, result.bytes, result.length);
        return result.length;
    }
}
