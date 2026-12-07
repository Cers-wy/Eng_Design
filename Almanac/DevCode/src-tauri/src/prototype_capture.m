#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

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
