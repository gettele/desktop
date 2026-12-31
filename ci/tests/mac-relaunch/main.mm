#include <Cocoa/Cocoa.h>
#include <crt_externs.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/sysctl.h>
#include <sys/time.h>
#include <unistd.h>

#include <string>
#include <vector>

namespace {

NSString *LogPath = nil;
NSString *Tag = @"";

[[nodiscard]] double Now() {
	auto value = timeval();
	gettimeofday(&value, nullptr);
	return value.tv_sec + value.tv_usec / 1e6;
}

[[nodiscard]] double StartTime() {
	int name[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid() };
	auto info = kinfo_proc();
	auto size = sizeof(info);
	if (sysctl(name, 4, &info, &size, nullptr, 0)) {
		return 0.;
	}
	const auto value = info.kp_proc.p_starttime;
	return value.tv_sec + value.tv_usec / 1e6;
}

void Event(NSString *name, NSDictionary *fields) {
	NSMutableDictionary *line = [NSMutableDictionary
		dictionaryWithDictionary:fields];
	line[@"event"] = name;
	line[@"tag"] = Tag;
	line[@"pid"] = @(getpid());
	line[@"time"] = @(Now());
	NSMutableData *data = [NSMutableData dataWithData:[NSJSONSerialization
		dataWithJSONObject:line
		options:0
		error:nil]];
	[data appendBytes:"\n" length:1];
	const auto file = open(
		[LogPath fileSystemRepresentation],
		O_WRONLY | O_APPEND | O_CREAT,
		0644);
	if (file >= 0) {
		write(file, [data bytes], [data length]);
		close(file);
	}
}

struct LogText {
	LogText(const char *value) : text(value) {
	}

	[[nodiscard]] LogText arg(const std::string &value) const {
		auto best = std::string::npos;
		for (auto i = 1; i != 10 && best == std::string::npos; ++i) {
			best = text.find('%' + std::to_string(i));
		}
		auto result = *this;
		if (best != std::string::npos) {
			result.text.replace(best, 2, value);
		}
		return result;
	}
	[[nodiscard]] LogText arg(int value) const {
		return arg(std::to_string(value));
	}

	std::string text;
};

[[nodiscard]] std::string NS2QString(NSString *value) {
	return [value UTF8String];
}

void WriteLog(const LogText &line) {
	Event(@"log", @{ @"text": @(line.text.c_str()) });
}

} // namespace

#define LOG(message) WriteLog(LogText message)

namespace Platform {
#include "relaunch_helper.mm"

bool Relaunch(NSArray<NSString*> *args, bool direct) {
	if (!direct && RelaunchAfterExit(args)) {
		return true;
	}
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
	NSDictionary *conf = @{
		NSWorkspaceLaunchConfigurationArguments: args,
	};
	[[NSWorkspace sharedWorkspace] launchApplicationAtURL:[NSURL fileURLWithPath:[[NSBundle mainBundle] bundlePath]] options:NSWorkspaceLaunchAsync | NSWorkspaceLaunchNewInstance configuration:conf error:0];
#pragma clang diagnostic pop
	return false;
}

} // namespace Platform

int main(int argc, char *argv[]) {
	@autoreleasepool {

	NSString *go = nil;
	auto old = pid_t();
	auto dieWith = pid_t();
	auto exitDelay = 0.;
	auto direct = false;
	auto bare = false;
	NSMutableArray<NSString*> *payload = [NSMutableArray array];
	const auto parse = [&](NSString *argument) {
		const auto value = [&](NSString *prefix) -> NSString* {
			return [argument hasPrefix:prefix]
				? [argument substringFromIndex:[prefix length]]
				: nil;
		};
		if (NSString *path = value(@"--t-log=")) {
			LogPath = [path retain];
		} else if (NSString *tag = value(@"--t-tag=")) {
			Tag = [tag retain];
		} else if (NSString *path = value(@"--t-go=")) {
			go = path;
		} else if (NSString *pid = value(@"--t-old=")) {
			old = [pid intValue];
		} else if (NSString *pid = value(@"--t-die-with=")) {
			dieWith = [pid intValue];
		} else if (NSString *delay = value(@"--t-exit-delay=")) {
			exitDelay = [delay doubleValue];
		} else if ([argument isEqualToString:@"--t-direct"]) {
			direct = true;
		} else if ([argument isEqualToString:@"--t-bare"]) {
			bare = true;
		} else {
			[payload addObject:argument];
		}
	};
	for (auto i = 1; i < argc; ++i) {
		parse(@(argv[i]));
	}
	if (!LogPath) {
		NSString *settings = [NSString
			stringWithContentsOfFile:[[[NSBundle mainBundle] bundlePath]
				stringByAppendingString:@".settings"]
			encoding:NSUTF8StringEncoding
			error:nil];
		for (NSString *line in [settings componentsSeparatedByString:@"\n"]) {
			if ([line length]) {
				parse(line);
			}
		}
	}
	if (!LogPath) {
		return 1;
	}

	NSMutableArray<NSString*> *hex = [NSMutableArray array];
	for (NSString *argument in payload) {
		NSMutableString *bytes = [NSMutableString string];
		for (auto c = [argument UTF8String]; *c; ++c) {
			[bytes appendFormat:@"%02x", (unsigned char)*c];
		}
		[hex addObject:bytes];
	}
	NSRunningApplication *previous = old
		? [NSRunningApplication runningApplicationWithProcessIdentifier:old]
		: nil;
	Event(@"start", @{
		@"args": hex,
		@"started": @(StartTime()),
		@"old": @(old),
		@"oldAlive": @(old && !kill(old, 0)),
		@"oldListed": @(previous && ![previous isTerminated]),
		@"alsoft": @(getenv("ALSOFT_LOGLEVEL") != nullptr),
		@"group": @(getpgrp()),
		@"parent": @(getppid()),
		@"version": [[NSBundle mainBundle]
			objectForInfoDictionaryKey:@"CFBundleShortVersionString"],
	});

	[[NSUserDefaults standardUserDefaults] registerDefaults:@{
		@"NSTreatUnknownArgumentsAsOpen": @"NO",
	}];
	NSApplication *app = [NSApplication sharedApplication];
	[app setActivationPolicy:NSApplicationActivationPolicyRegular];
	__block auto goneAt = 0.;
	[NSTimer scheduledTimerWithTimeInterval:0.05 repeats:YES block:^(NSTimer *timer) {
		if (dieWith && !goneAt && kill(dieWith, 0)) {
			goneAt = Now();
		}
		const auto dying = goneAt && (Now() > goneAt + 1.2);
		if (dying) {
			Event(@"died", @{});
			_exit(0);
		} else if (go && !access([go fileSystemRepresentation], F_OK)) {
			[timer invalidate];
			[app stop:nil];
			[app postEvent:[NSEvent
				otherEventWithType:NSEventTypeApplicationDefined
				location:NSZeroPoint
				modifierFlags:0
				timestamp:0
				windowNumber:0
				context:nil
				subtype:0
				data1:0
				data2:0] atStart:YES];
		}
	}];
	[app run];

	setenv("ALSOFT_LOGLEVEL", "3", 1);
	NSMutableArray<NSString*> *args = [NSMutableArray array];
	if (!bare) {
		[args addObject:[@"--t-log=" stringByAppendingString:LogPath]];
		[args addObject:[@"--t-tag=" stringByAppendingString:Tag]];
		[args addObject:[NSString stringWithFormat:@"--t-old=%d", getpid()]];
	}
	[args addObjectsFromArray:payload];
	const auto helper = Platform::Relaunch(args, direct);
	Event(@"relaunch", @{ @"helper": @(helper) });
	usleep(useconds_t(exitDelay * 1e6));
	Event(@"exit", @{});

	}
	return 0;
}
