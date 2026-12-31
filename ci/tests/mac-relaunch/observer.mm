#include <Cocoa/Cocoa.h>

#include <cstdio>
#include <cstring>
#include <sys/time.h>

int main(int argc, char *argv[]) {
	@autoreleasepool {

	if (argc < 3) {
		return 1;
	}
	NSString *identifier = @(argv[2]);
	if (!strcmp(argv[1], "list")) {
		NSArray<NSRunningApplication*> *running = [NSRunningApplication
			runningApplicationsWithBundleIdentifier:identifier];
		for (NSRunningApplication *app in running) {
			if (![app isTerminated]) {
				printf("%d\n", [app processIdentifier]);
			}
		}
		return 0;
	}
	NSNotificationCenter *center = [[NSWorkspace sharedWorkspace]
		notificationCenter];
	NSArray<NSNotificationName> *names = @[
		NSWorkspaceWillLaunchApplicationNotification,
		NSWorkspaceDidLaunchApplicationNotification,
		NSWorkspaceDidTerminateApplicationNotification,
	];
	for (NSNotificationName name in names) {
		[center addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) {
			NSRunningApplication *app
				= note.userInfo[NSWorkspaceApplicationKey];
			if ([app.bundleIdentifier isEqualToString:identifier]) {
				auto value = timeval();
				gettimeofday(&value, nullptr);
				printf(
					"%.6f %s %d\n",
					value.tv_sec + value.tv_usec / 1e6,
					[name UTF8String],
					app.processIdentifier);
				fflush(stdout);
			}
		}];
	}
	printf("ready\n");
	fflush(stdout);
	[[NSRunLoop currentRunLoop] run];

	}
	return 0;
}
