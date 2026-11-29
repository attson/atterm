#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#import <AVFoundation/AVFoundation.h>
#include <stdint.h>
#include "_cgo_export.h"

enum {
    ATVoiceEventPartial = 1,
    ATVoiceEventFinal = 2,
    ATVoiceEventEnded = 3,
    ATVoiceEventError = 4,
};

enum {
    ATVoiceErrorNone = 0,
    ATVoiceErrorPermissionDenied = 1,
    ATVoiceErrorPermissionRestricted = 2,
    ATVoiceErrorRecognizerUnavailable = 3,
    ATVoiceErrorLocaleUnavailable = 4,
    ATVoiceErrorMicrophoneBusy = 5,
    ATVoiceErrorNoSpeech = 6,
    ATVoiceErrorInterrupted = 7,
    ATVoiceErrorInternal = 8,
};

static void ATOnMainSync(dispatch_block_t block) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

@interface AttermVoiceManager : NSObject <AVSpeechSynthesizerDelegate>
@property(nonatomic, strong) AVAudioEngine *audioEngine;
@property(nonatomic, strong) id recognizer;
@property(nonatomic, strong) id recognitionRequest;
@property(nonatomic, strong) id recognitionTask;
@property(nonatomic, copy) NSString *requestID;
@property(nonatomic) BOOL tapInstalled;
@property(nonatomic) BOOL receivedText;
@property(nonatomic) BOOL stopRequested;
@property(nonatomic, strong) id synthesizer;
@property(nonatomic) uint64_t speechToken;
@property(nonatomic, strong) id speechUtterance;
- (int)startAvailableRecognition:(NSString *)requestID locale:(NSString *)locale API_AVAILABLE(macos(10.15));
- (void)authorizeMicrophoneForRequest:(NSString *)requestID locale:(NSString *)locale API_AVAILABLE(macos(10.15));
- (void)beginRecognitionForRequest:(NSString *)requestID locale:(NSString *)locale API_AVAILABLE(macos(10.15));
- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer
 didFinishSpeechUtterance:(AVSpeechUtterance *)utterance API_AVAILABLE(macos(10.14));
- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer
 didCancelSpeechUtterance:(AVSpeechUtterance *)utterance API_AVAILABLE(macos(10.14));
@end

@implementation AttermVoiceManager

+ (instancetype)shared {
    static AttermVoiceManager *manager;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        manager = [[AttermVoiceManager alloc] init];
    });
    return manager;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _audioEngine = [[AVAudioEngine alloc] init];
        if (@available(macOS 10.14, *)) {
            _synthesizer = [[AVSpeechSynthesizer alloc] init];
            [_synthesizer setDelegate:self];
        }
    }
    return self;
}

+ (NSArray<NSString *> *)localRecognitionLocales {
    NSMutableArray<NSString *> *locales = [NSMutableArray array];
    if (@available(macOS 10.15, *)) {
        for (NSLocale *locale in [SFSpeechRecognizer supportedLocales]) {
            SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:locale];
            if (recognizer.supportsOnDeviceRecognition) {
                [locales addObject:locale.localeIdentifier];
            }
        }
    }
    [locales sortUsingSelector:@selector(compare:)];
    return locales;
}

+ (NSDictionary *)capabilities {
    NSArray<NSString *> *locales = [self localRecognitionLocales];
    NSMutableArray<NSDictionary *> *voices = [NSMutableArray array];
    if (@available(macOS 10.14, *)) {
        for (AVSpeechSynthesisVoice *voice in [AVSpeechSynthesisVoice speechVoices]) {
            AVSpeechSynthesisVoice *defaultVoice = [AVSpeechSynthesisVoice voiceWithLanguage:voice.language];
            [voices addObject:@{
                @"id": voice.identifier ?: @"",
                @"name": voice.name ?: @"",
                @"locale": voice.language ?: @"",
                @"default": @([defaultVoice.identifier isEqualToString:voice.identifier]),
            }];
        }
    }
    return @{
        @"recognition": @(locales.count > 0),
        @"synthesis": @(voices.count > 0),
        @"onDeviceRecognition": @(locales.count > 0),
        @"recognitionLocales": locales,
        @"synthesisVoices": voices,
    };
}

- (int)startRecognition:(NSString *)requestID locale:(NSString *)locale {
    if (@available(macOS 10.15, *)) {
        return [self startAvailableRecognition:requestID locale:locale];
    }
    return ATVoiceErrorRecognizerUnavailable;
}

- (int)startAvailableRecognition:(NSString *)requestID locale:(NSString *)locale {
    if (self.requestID != nil) {
        return ATVoiceErrorMicrophoneBusy;
    }
    self.requestID = requestID;
    self.receivedText = NO;
    self.stopRequested = NO;

    SFSpeechRecognizerAuthorizationStatus status = [SFSpeechRecognizer authorizationStatus];
    if (status == SFSpeechRecognizerAuthorizationStatusAuthorized) {
        [self authorizeMicrophoneForRequest:requestID locale:locale];
    } else if (status == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
        __weak typeof(self) weakSelf = self;
        [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus nextStatus) {
            dispatch_async(dispatch_get_main_queue(), ^{
                typeof(self) selfRef = weakSelf;
                if (selfRef == nil || ![selfRef.requestID isEqualToString:requestID]) return;
                if (nextStatus == SFSpeechRecognizerAuthorizationStatusAuthorized) {
                    [selfRef authorizeMicrophoneForRequest:requestID locale:locale];
                } else if (nextStatus == SFSpeechRecognizerAuthorizationStatusRestricted) {
                    [selfRef finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorPermissionRestricted cancel:YES];
                } else {
                    [selfRef finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorPermissionDenied cancel:YES];
                }
            });
        }];
    } else if (status == SFSpeechRecognizerAuthorizationStatusRestricted) {
        [self finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorPermissionRestricted cancel:YES];
    } else {
        [self finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorPermissionDenied cancel:YES];
    }
    return ATVoiceErrorNone;
}

- (void)authorizeMicrophoneForRequest:(NSString *)requestID locale:(NSString *)locale {
    AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (status == AVAuthorizationStatusAuthorized) {
        [self beginRecognitionForRequest:requestID locale:locale];
        return;
    }
    if (status == AVAuthorizationStatusNotDetermined) {
        __weak typeof(self) weakSelf = self;
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
            dispatch_async(dispatch_get_main_queue(), ^{
                typeof(self) selfRef = weakSelf;
                if (selfRef == nil || ![selfRef.requestID isEqualToString:requestID]) return;
                if (granted) {
                    [selfRef beginRecognitionForRequest:requestID locale:locale];
                } else {
                    [selfRef finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorPermissionDenied cancel:YES];
                }
            });
        }];
        return;
    }
    int code = status == AVAuthorizationStatusRestricted
        ? ATVoiceErrorPermissionRestricted
        : ATVoiceErrorPermissionDenied;
    [self finishRecognition:ATVoiceEventError text:@"" error:code cancel:YES];
}

- (void)beginRecognitionForRequest:(NSString *)requestID locale:(NSString *)locale {
    if (![self.requestID isEqualToString:requestID]) return;
    if (@available(macOS 10.15, *)) {
        SFSpeechRecognizer *recognizer = nil;
        if (locale.length > 0) {
            recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[[NSLocale alloc] initWithLocaleIdentifier:locale]];
        } else {
            recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale currentLocale]];
            if (!recognizer.supportsOnDeviceRecognition) {
                NSString *fallback = [AttermVoiceManager localRecognitionLocales].firstObject;
                if (fallback != nil) {
                    recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[[NSLocale alloc] initWithLocaleIdentifier:fallback]];
                }
            }
        }
        if (recognizer == nil || !recognizer.supportsOnDeviceRecognition || !recognizer.available) {
            int code = locale.length > 0 ? ATVoiceErrorLocaleUnavailable : ATVoiceErrorRecognizerUnavailable;
            [self finishRecognition:ATVoiceEventError text:@"" error:code cancel:YES];
            return;
        }

        SFSpeechAudioBufferRecognitionRequest *request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
        request.requiresOnDeviceRecognition = YES;
        request.shouldReportPartialResults = YES;
        AVAudioInputNode *input = self.audioEngine.inputNode;
        AVAudioFormat *format = [input outputFormatForBus:0];
        if (format.sampleRate <= 0 || format.channelCount == 0) {
            [self finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorRecognizerUnavailable cancel:YES];
            return;
        }
        [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
            [request appendAudioPCMBuffer:buffer];
        }];
        self.tapInstalled = YES;
        self.recognizer = recognizer;
        self.recognitionRequest = request;

        __weak typeof(self) weakSelf = self;
        self.recognitionTask = [recognizer recognitionTaskWithRequest:request resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                typeof(self) selfRef = weakSelf;
                if (selfRef == nil || ![selfRef.requestID isEqualToString:requestID]) return;
                if (result != nil) {
                    NSString *text = result.bestTranscription.formattedString ?: @"";
                    if (text.length > 0) selfRef.receivedText = YES;
                    if (result.final) {
                        if ([[text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] length] == 0) {
                            [selfRef finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorNoSpeech cancel:NO];
                        } else {
                            [selfRef finishRecognition:ATVoiceEventFinal text:text error:ATVoiceErrorNone cancel:NO];
                        }
                        return;
                    }
                    [selfRef emitRecognition:ATVoiceEventPartial text:text error:ATVoiceErrorNone];
                }
                if (error != nil) {
                    int code = selfRef.receivedText ? ATVoiceErrorInterrupted : ATVoiceErrorNoSpeech;
                    [selfRef finishRecognition:ATVoiceEventError text:@"" error:code cancel:NO];
                }
            });
        }];

        [self.audioEngine prepare];
        NSError *engineError = nil;
        if (![self.audioEngine startAndReturnError:&engineError]) {
            [self finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorInternal cancel:YES];
            return;
        }
        if (self.stopRequested) {
            [self stopRecognition];
        }
    } else {
        [self finishRecognition:ATVoiceEventError text:@"" error:ATVoiceErrorRecognizerUnavailable cancel:YES];
    }
}

- (int)stopRecognition {
    if (self.requestID == nil) return ATVoiceErrorNone;
    self.stopRequested = YES;
    [self.recognitionRequest endAudio];
    [self stopCapture];
    return ATVoiceErrorNone;
}

- (int)cancelRecognition {
    if (self.requestID == nil) return ATVoiceErrorNone;
    [self finishRecognition:0 text:@"" error:ATVoiceErrorNone cancel:YES];
    return ATVoiceErrorNone;
}

- (void)stopCapture {
    if (self.audioEngine.running) {
        [self.audioEngine stop];
    }
    if (self.tapInstalled) {
        [self.audioEngine.inputNode removeTapOnBus:0];
        self.tapInstalled = NO;
    }
}

- (void)emitRecognition:(int)eventType text:(NSString *)text error:(int)errorCode {
    if (self.requestID == nil) return;
    NSData *textData = [text dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
    attermVoiceRecognitionCallback(
        (char *)self.requestID.UTF8String,
        eventType,
        (char *)textData.bytes,
        (int)textData.length,
        errorCode
    );
}

- (void)finishRecognition:(int)eventType text:(NSString *)text error:(int)errorCode cancel:(BOOL)cancel {
    NSString *requestID = self.requestID;
    if (requestID == nil) return;
    [self stopCapture];
    if (cancel) [self.recognitionTask cancel];
    self.recognitionTask = nil;
    self.recognitionRequest = nil;
    self.recognizer = nil;
    self.requestID = nil;
    self.receivedText = NO;
    self.stopRequested = NO;
    if (eventType != 0) {
        NSData *textData = [text dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
        attermVoiceRecognitionCallback(
            (char *)requestID.UTF8String,
            eventType,
            (char *)textData.bytes,
            (int)textData.length,
            errorCode
        );
    }
}

- (int)speakToken:(uint64_t)token
              text:(NSString *)text
            locale:(NSString *)locale
           voiceID:(NSString *)voiceID
              rate:(double)rate {
    if (@available(macOS 10.14, *)) {
        [self cancelSpeech];
        if (text.length == 0) {
            attermVoiceSynthesisCallback(token, ATVoiceErrorNone);
            return ATVoiceErrorNone;
        }
        AVSpeechUtterance *utterance = [[AVSpeechUtterance alloc] initWithString:text];
        AVSpeechSynthesisVoice *voice = nil;
        if (voiceID.length > 0) voice = [AVSpeechSynthesisVoice voiceWithIdentifier:voiceID];
        if (voice == nil && locale.length > 0) voice = [AVSpeechSynthesisVoice voiceWithLanguage:locale];
        utterance.voice = voice;
        double bounded = MIN(2.0, MAX(0.5, rate));
        float scaled = AVSpeechUtteranceDefaultSpeechRate * (float)bounded;
        utterance.rate = MIN(AVSpeechUtteranceMaximumSpeechRate, MAX(AVSpeechUtteranceMinimumSpeechRate, scaled));
        self.speechToken = token;
        self.speechUtterance = utterance;
        [self.synthesizer speakUtterance:utterance];
        return ATVoiceErrorNone;
    }
    return ATVoiceErrorInternal;
}

- (void)cancelSpeech {
    uint64_t token = self.speechToken;
    self.speechToken = 0;
    self.speechUtterance = nil;
    if (@available(macOS 10.14, *)) {
        AVSpeechSynthesizer *synthesizer = self.synthesizer;
        if (synthesizer.speaking) {
            [synthesizer stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
        }
    }
    if (token != 0) {
        attermVoiceSynthesisCallback(token, ATVoiceErrorInterrupted);
    }
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer didFinishSpeechUtterance:(AVSpeechUtterance *)utterance {
    if (utterance != self.speechUtterance) return;
    uint64_t token = self.speechToken;
    self.speechToken = 0;
    self.speechUtterance = nil;
    if (token != 0) attermVoiceSynthesisCallback(token, ATVoiceErrorNone);
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer didCancelSpeechUtterance:(AVSpeechUtterance *)utterance {
    if (utterance != self.speechUtterance) return;
    uint64_t token = self.speechToken;
    self.speechToken = 0;
    self.speechUtterance = nil;
    if (token != 0) attermVoiceSynthesisCallback(token, ATVoiceErrorInterrupted);
}

@end

char *atterm_voice_capabilities(void) {
    __block char *out = NULL;
    ATOnMainSync(^{
        NSDictionary *payload = [AttermVoiceManager capabilities];
        NSData *json = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
        if (json == nil) return;
        out = malloc(json.length + 1);
        if (out == NULL) return;
        memcpy(out, json.bytes, json.length);
        out[json.length] = 0;
    });
    return out;
}

int atterm_voice_start(const char *requestID, const char *locale) {
    if (requestID == NULL) return ATVoiceErrorInternal;
    __block int result = ATVoiceErrorInternal;
    ATOnMainSync(^{
        NSString *rid = [NSString stringWithUTF8String:requestID];
        NSString *loc = locale == NULL ? @"" : [NSString stringWithUTF8String:locale];
        result = [[AttermVoiceManager shared] startRecognition:rid locale:loc ?: @""];
    });
    return result;
}

int atterm_voice_stop(void) {
    __block int result = ATVoiceErrorNone;
    ATOnMainSync(^{ result = [[AttermVoiceManager shared] stopRecognition]; });
    return result;
}

int atterm_voice_cancel(void) {
    __block int result = ATVoiceErrorNone;
    ATOnMainSync(^{ result = [[AttermVoiceManager shared] cancelRecognition]; });
    return result;
}

int atterm_voice_speak(uint64_t token, const char *text, int textLen,
                       const char *locale, const char *voiceID, double rate) {
    if (text == NULL || textLen < 0) return ATVoiceErrorInternal;
    __block int result = ATVoiceErrorInternal;
    ATOnMainSync(^{
        NSString *value = [[NSString alloc] initWithBytes:text length:(NSUInteger)textLen encoding:NSUTF8StringEncoding];
        NSString *loc = locale == NULL ? @"" : [NSString stringWithUTF8String:locale];
        NSString *vid = voiceID == NULL ? @"" : [NSString stringWithUTF8String:voiceID];
        if (value == nil) {
            result = ATVoiceErrorInternal;
            return;
        }
        result = [[AttermVoiceManager shared] speakToken:token text:value locale:loc ?: @"" voiceID:vid ?: @"" rate:rate];
    });
    return result;
}

int atterm_voice_stop_speaking(void) {
    ATOnMainSync(^{ [[AttermVoiceManager shared] cancelSpeech]; });
    return ATVoiceErrorNone;
}
