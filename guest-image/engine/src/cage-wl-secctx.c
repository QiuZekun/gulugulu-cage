/*
 * Gulugulu Engine v0.1 - Wayland wp-security-context-v1 socket isolator.
 *
 * Usage:
 *   1. Create restricted per-cage Wayland socket and hold close_fd open until SIGTERM/SIGINT:
 *      cage-wl-secctx <root_wayland_socket> <cage_socket_path> <app_id> <instance_id> <uid> <gid>
 *
 *   2. Enumerate visible Wayland globals on a socket (for automated security-context verification):
 *      cage-wl-secctx --list-globals <wayland_socket_path>
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>
#include <wayland-client.h>

#include "security-context-v1-client-protocol.h"

static volatile sig_atomic_t g_stop = 0;

static void handle_signal(int sig) {
    (void)sig;
    g_stop = 1;
}

struct registry_state {
    struct wp_security_context_manager_v1 *secctx_mgr;
    int print_globals;
};

static void on_registry_global(
    void *data,
    struct wl_registry *registry,
    uint32_t name,
    const char *interface,
    uint32_t version
) {
    struct registry_state *st = (struct registry_state *)data;
    if (st->print_globals) {
        printf("%s\n", interface);
        return;
    }
    if (strcmp(interface, wp_security_context_manager_v1_interface.name) == 0) {
        uint32_t bind_ver = version < 1 ? version : 1;
        st->secctx_mgr = (struct wp_security_context_manager_v1 *)wl_registry_bind(
            registry,
            name,
            &wp_security_context_manager_v1_interface,
            bind_ver
        );
    }
}

static void on_registry_global_remove(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data;
    (void)registry;
    (void)name;
}

static const struct wl_registry_listener k_registry_listener = {
    .global = on_registry_global,
    .global_remove = on_registry_global_remove,
};

static int run_list_globals(const char *sock_path) {
    struct wl_display *display = wl_display_connect(sock_path);
    if (!display) {
        fprintf(stderr, "wl_display_connect(%s) failed: %s\n", sock_path, strerror(errno));
        return 1;
    }
    struct registry_state st;
    memset(&st, 0, sizeof(st));
    st.print_globals = 1;

    struct wl_registry *reg = wl_display_get_registry(display);
    wl_registry_add_listener(reg, &k_registry_listener, &st);
    if (wl_display_roundtrip(display) < 0) {
        fprintf(stderr, "wl_display_roundtrip failed\n");
        wl_registry_destroy(reg);
        wl_display_disconnect(display);
        return 1;
    }
    wl_registry_destroy(reg);
    wl_display_disconnect(display);
    fflush(stdout);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 3 && strcmp(argv[1], "--list-globals") == 0) {
        return run_list_globals(argv[2]);
    }

    if (argc != 7) {
        fprintf(
            stderr,
            "Usage:\n"
            "  %s <root_wl_sock> <cage_wl_sock> <app_id> <instance_id> <uid> <gid>\n"
            "  %s --list-globals <wl_sock>\n",
            argv[0],
            argv[0]
        );
        return 2;
    }

    const char *root_sock = argv[1];
    const char *cage_sock = argv[2];
    const char *app_id = argv[3];
    const char *instance_id = argv[4];
    uid_t target_uid = (uid_t)strtoul(argv[5], NULL, 10);
    gid_t target_gid = (gid_t)strtoul(argv[6], NULL, 10);

    struct sockaddr_un addr;
    if (strlen(cage_sock) >= sizeof(addr.sun_path)) {
        fprintf(stderr, "cage_sock path too long: %s\n", cage_sock);
        return 2;
    }

    unlink(cage_sock);

    int listen_fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listen_fd < 0) {
        perror("socket(AF_UNIX)");
        return 1;
    }

    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    strncpy(addr.sun_path, cage_sock, sizeof(addr.sun_path) - 1);

    if (bind(listen_fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        perror("bind(cage_sock)");
        close(listen_fd);
        return 1;
    }

    if (chown(cage_sock, target_uid, target_gid) < 0) {
        perror("chown(cage_sock)");
        close(listen_fd);
        unlink(cage_sock);
        return 1;
    }

    if (chmod(cage_sock, 0660) < 0) {
        perror("chmod(cage_sock)");
        close(listen_fd);
        unlink(cage_sock);
        return 1;
    }

    if (listen(listen_fd, 64) < 0) {
        perror("listen(cage_sock)");
        close(listen_fd);
        unlink(cage_sock);
        return 1;
    }

    int close_fds[2] = {-1, -1};
    if (pipe2(close_fds, O_CLOEXEC) < 0) {
        perror("pipe2");
        close(listen_fd);
        unlink(cage_sock);
        return 1;
    }

    struct wl_display *display = wl_display_connect(root_sock);
    if (!display) {
        fprintf(stderr, "wl_display_connect(%s) failed: %s\n", root_sock, strerror(errno));
        close(close_fds[0]);
        close(close_fds[1]);
        close(listen_fd);
        unlink(cage_sock);
        return 1;
    }

    struct registry_state st;
    memset(&st, 0, sizeof(st));
    struct wl_registry *reg = wl_display_get_registry(display);
    wl_registry_add_listener(reg, &k_registry_listener, &st);
    if (wl_display_roundtrip(display) < 0 || !st.secctx_mgr) {
        fprintf(stderr, "wp_security_context_manager_v1 unavailable on %s\n", root_sock);
        if (st.secctx_mgr) {
            wp_security_context_manager_v1_destroy(st.secctx_mgr);
        }
        wl_registry_destroy(reg);
        wl_display_disconnect(display);
        close(close_fds[0]);
        close(close_fds[1]);
        close(listen_fd);
        unlink(cage_sock);
        return 1;
    }

    struct wp_security_context_v1 *ctx = wp_security_context_manager_v1_create_listener(
        st.secctx_mgr,
        listen_fd,
        close_fds[0]
    );
    wp_security_context_v1_set_sandbox_engine(ctx, "io.gulugulu.cage");
    wp_security_context_v1_set_app_id(ctx, app_id);
    wp_security_context_v1_set_instance_id(ctx, instance_id);
    wp_security_context_v1_commit(ctx);

    int rt = wl_display_roundtrip(display);
    int wl_err = wl_display_get_error(display);

    wp_security_context_v1_destroy(ctx);
    wp_security_context_manager_v1_destroy(st.secctx_mgr);
    wl_registry_destroy(reg);
    wl_display_disconnect(display);

    /* Compositor duplicated listen_fd and close_fds[0]; keep only close_fds[1] open. */
    close(listen_fd);
    close(close_fds[0]);

    if (rt < 0 || wl_err != 0) {
        fprintf(stderr, "security-context commit failed (rt=%d, wl_err=%d)\n", rt, wl_err);
        close(close_fds[1]);
        unlink(cage_sock);
        return 1;
    }

    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = handle_signal;
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);

    printf("READY\n");
    fflush(stdout);

    while (!g_stop) {
        pause();
    }

    close(close_fds[1]);
    unlink(cage_sock);
    return 0;
}
