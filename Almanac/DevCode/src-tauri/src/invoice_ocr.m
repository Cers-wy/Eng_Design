#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>

static CGImageRef pdfPageImage(CGPDFPageRef page) {
    CGRect box = CGPDFPageGetBoxRect(page, kCGPDFCropBox);
    int rotation = CGPDFPageGetRotationAngle(page);
    if (rotation % 180 != 0) {
        box.size = CGSizeMake(box.size.height, box.size.width);
    }
    CGFloat edge = MAX(box.size.width, box.size.height);
    if (!isfinite(edge) || edge <= 0) return NULL;
    size_t width = MAX(1, ceil(2200 * box.size.width / edge));
    size_t height = MAX(1, ceil(2200 * box.size.height / edge));
    CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(NULL, width, height, 8, 0, color, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(color);
    if (!context) return NULL;
    CGRect frame = CGRectMake(0, 0, width, height);
    CGContextSetRGBFillColor(context, 1, 1, 1, 1);
    CGContextFillRect(context, frame);
    CGContextConcatCTM(context, CGPDFPageGetDrawingTransform(page, kCGPDFCropBox, frame, 0, true));
    CGContextDrawPDFPage(context, page);
    CGImageRef image = CGBitmapContextCreateImage(context);
    CGContextRelease(context);
    return image;
}

static NSArray *recognizeImage(CGImageRef image) {
    if (@available(macOS 11.0, *)) {
        VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        request.recognitionLanguages = @[@"zh-Hans", @"en-US"];
        request.usesLanguageCorrection = NO;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        if (![handler performRequests:@[request] error:nil]) return nil;
        NSMutableArray *items = [NSMutableArray array];
        for (VNRecognizedTextObservation *observation in request.results) {
            VNRecognizedText *candidate = [observation topCandidates:1].firstObject;
            if (!candidate.string.length) continue;
            CGRect bounds = observation.boundingBox;
            [items addObject:@{@"text": candidate.string, @"x": @(CGRectGetMinX(bounds)),
                @"y": @(CGRectGetMidY(bounds)), @"height": @(CGRectGetHeight(bounds))}];
        }
        return items;
    }
    return nil;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2 || (strcmp(argv[1], "pdf") && strcmp(argv[1], "image"))) return EXIT_FAILURE;
        bool pdf = strcmp(argv[1], "pdf") == 0;
        const NSUInteger limit = 32 * 1024 * 1024;
        NSData *data = [NSFileHandle.fileHandleWithStandardInput readDataOfLength:limit + 1];
        if (!data.length || data.length > limit) return EXIT_FAILURE;
        NSMutableArray *pages = [NSMutableArray array];
        if (pdf) {
            CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)data);
            CGPDFDocumentRef document = CGPDFDocumentCreateWithProvider(provider);
            CGDataProviderRelease(provider);
            if (!document) return EXIT_FAILURE;
            size_t count = MIN(4, CGPDFDocumentGetNumberOfPages(document));
            for (size_t index = 1; index <= count; ++index) {
                @autoreleasepool {
                    CGImageRef image = pdfPageImage(CGPDFDocumentGetPage(document, index));
                    if (!image) continue;
                    NSArray *items = recognizeImage(image);
                    if (items) [pages addObject:items];
                    CGImageRelease(image);
                }
            }
            CGPDFDocumentRelease(document);
        } else {
            CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
            if (!source) return EXIT_FAILURE;
            NSDictionary *options = @{(__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
                (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @2200};
            CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
            CFRelease(source);
            if (!image) return EXIT_FAILURE;
            NSArray *items = recognizeImage(image);
            if (items) [pages addObject:items];
            CGImageRelease(image);
        }
        if (!pages.count) return EXIT_FAILURE;
        NSData *json = [NSJSONSerialization dataWithJSONObject:pages options:0 error:nil];
        if (!json || fwrite(json.bytes, 1, json.length, stdout) != json.length) return EXIT_FAILURE;
        return fflush(stdout) == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
    }
}
