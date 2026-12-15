"""Desktop UI. Launch with python -m builder.gui or the frozen Windows EXE."""

import json
import ipaddress
import os
from pathlib import Path
import queue
import re
import socket
import sys
import threading
from datetime import datetime, timezone
import tkinter as tk
from tkinter import ttk, filedialog, messagebox
from tkinter import font as tkfont
from urllib.parse import urlsplit

from .build import build, application_directory, data_root, cancel_build, BuildCancelled
from . import selfupdate
from .resources import LANGUAGES, NAMES, TEXT_LANGUAGES, TEXT_NAMES, find_assets, ensure_outside, source_roots

ALL_NAMES = {**NAMES, **TEXT_NAMES}
from .server import ResourceServer
from .discovery import find_games as steam_games


def configure_ui_font(window):
    # Legacy Windows bitmap fonts can render Cyrillic while dropping Latin
    # accents. Use a Unicode outline font for controls and popup lists alike.
    available = {family.casefold(): family for family in tkfont.families(window)}
    preferred = (
        ("Segoe UI", "Tahoma", "Arial")
        if sys.platform == "win32"
        else ("Noto Sans", "DejaVu Sans", "Liberation Sans")
    )
    family = next(
        (
            available[name.casefold()]
            for name in preferred
            if name.casefold() in available
        ),
        None,
    )
    if family is None:
        return
    for name in (
        "TkDefaultFont",
        "TkTextFont",
        "TkMenuFont",
        "TkHeadingFont",
        "TkCaptionFont",
        "TkIconFont",
        "TkTooltipFont",
    ):
        try:
            tkfont.nametofont(name, root=window).configure(family=family, size=10)
        except tk.TclError:
            pass
    ttk.Style(window).configure(".", font="TkDefaultFont")
    window.option_add("*TCombobox*Listbox.font", "TkTextFont")


def dark_title_bar(window):
    """Windows draws the title bar and frame itself: ask it for the dark one
    (Windows 10 20H1 and later; older ones keep the light frame)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        window.update_idletasks()
        hwnd = ctypes.windll.user32.GetParent(window.winfo_id()) or window.winfo_id()
        on = ctypes.c_int(1)
        for attribute in (20, 19):  # DWMWA_USE_IMMERSIVE_DARK_MODE, its pre-20H1 number
            if ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, attribute, ctypes.byref(on), ctypes.sizeof(on)) == 0:
                break
        # Redraw the frame now: Windows 10 repaints a shown window's title
        # bar only when it is activated again.
        ctypes.windll.user32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0020)
        if window.winfo_ismapped():
            active = ctypes.windll.user32.GetForegroundWindow() == hwnd
            ctypes.windll.user32.SendMessageW(hwnd, 0x0086, int(not active), 0)  # WM_NCACTIVATE
            ctypes.windll.user32.SendMessageW(hwnd, 0x0086, int(active), 0)
    except Exception:
        pass  # Only the frame's colour.


def window_icon(window):
    """The Builder's icon (tools/make_builder_icon.py) instead of Tk's feather,
    for this window and every dialog it opens."""
    try:
        window.builder_icon = tk.PhotoImage(master=window, file=str(Path(__file__).with_name("icon.png")))
        window.iconphoto(True, window.builder_icon)
    except Exception:
        pass


def configure_dark_theme(window):
    """Use the same palette on Windows/Linux, independent of OS light mode."""
    bg, panel, field = "#171b22", "#202630", "#262e3a"
    text, muted, accent = "#e8edf5", "#9daabd", "#345985"
    style = ttk.Style(window)
    if "clam" in style.theme_names():
        style.theme_use("clam")
    window.configure(background=bg)
    window.option_add("*background", bg)
    window.option_add("*foreground", text)
    window.option_add("*Text.background", field)
    window.option_add("*Text.foreground", text)
    window.option_add("*Text.insertBackground", text)
    window.option_add("*Text.selectBackground", accent)
    window.option_add("*TCombobox*Listbox.background", field)
    window.option_add("*TCombobox*Listbox.foreground", text)
    window.option_add("*TCombobox*Listbox.selectBackground", accent)
    window.option_add("*TCombobox*Listbox.selectForeground", text)
    style.configure(
        ".",
        background=bg,
        foreground=text,
        bordercolor="#414c5d",
        lightcolor=panel,
        darkcolor=bg,
        focuscolor=accent,
    )
    style.map(".", foreground=[("disabled", muted)])
    style.configure("TButton", background=panel, padding=(8, 5))
    style.map(
        "TButton",
        background=[("pressed", accent), ("active", "#303d50")],
        foreground=[("disabled", muted)],
    )
    for name in ("TCheckbutton", "TRadiobutton"):
        style.configure(
            name, background=bg, indicatorbackground=field, indicatorforeground=text
        )
        style.map(
            name,
            background=[("active", panel)],
            indicatorbackground=[("selected", accent), ("disabled", panel)],
            foreground=[("disabled", muted)],
        )
    for name in ("TEntry", "TCombobox", "TSpinbox"):
        style.configure(
            name,
            fieldbackground=field,
            background=field,
            foreground=text,
            insertcolor=text,
            selectbackground=accent,
            selectforeground=text,
            arrowcolor=text,
        )
        style.map(
            name,
            fieldbackground=[("disabled", panel), ("readonly", field)],
            foreground=[("disabled", muted), ("readonly", text)],
            selectbackground=[("readonly", accent)],
        )
    style.configure("TLabelframe", background=bg, bordercolor="#414c5d")
    style.configure("TLabelframe.Label", background=bg, foreground=text)
    style.configure("TScrollbar", background=panel, troughcolor=bg, arrowcolor=text)


def local_ips():
    found = set()
    preferred = None
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("192.0.2.1", 9))
            preferred = sock.getsockname()[0]
            found.add(preferred)
    except OSError:
        pass
    try:
        found.update(
            item[4][0]
            for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        )
    except OSError:
        pass

    def priority(value):
        ip = ipaddress.ip_address(value)
        private = any(
            ip in ipaddress.ip_network(net)
            for net in ("192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12")
        )
        return (0 if private and value == preferred else 1 if private else 2, value)

    return sorted((ip for ip in found if not ip.startswith("127.")), key=priority) or [
        "127.0.0.1"
    ]


def open_folder(folder):
    """The platform file manager at this folder."""
    import subprocess

    if sys.platform == "win32":
        os.startfile(str(folder))
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)])


SETTINGS_FILE = "builder-settings.json"


def load_settings(appdir):
    """What the last build remembered, next to the Builder; {} when unreadable."""
    try:
        data = json.loads((Path(appdir) / SETTINGS_FILE).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(appdir, **values):
    """Merge values into the settings file; a read-only folder only loses them."""
    data = load_settings(appdir)
    data.update(values)
    path = Path(appdir) / SETTINGS_FILE
    try:
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(temp, path)
    except OSError:
        pass


class BuilderWindow:
    def __init__(self, window):
        self.window = window
        configure_ui_font(window)
        configure_dark_theme(window)
        window_icon(window)
        dark_title_bar(window)
        # Dialogs too, when they appear.
        # (Windows makes their frame just after <Map>.)
        window.bind_class("Toplevel", "<Map>", lambda event: event.widget.after(50, dark_title_bar, event.widget), add="+")
        self.window.title("TESL Reborn Builder")
        self.window.geometry("850x850")
        self.events = queue.Queue()
        self.server = None
        self.result = None
        self.running = False
        self.installing = False
        self.server_starting = False
        self.connection_popup = None
        self.qr = None
        self.appdir = application_directory()
        self.saved_language_selection = None
        self.public_url = tk.StringVar()
        self.cert = tk.StringVar()
        self.key = tk.StringVar()
        self.port = tk.StringVar(value="0")
        root = ttk.Frame(window, padding=12)
        root.pack(fill="both", expand=True)
        ttk.Label(
            root, text="TESL Reborn · Android builder", font=("", 19, "bold")
        ).pack(anchor="w")
        ttk.Label(root, text="Your PC game and original XAPK are read-only.").pack(
            anchor="w"
        )
        uirow = ttk.Frame(root)
        uirow.pack(fill="x", pady=4)
        ttk.Label(uirow, text="Interface language:").pack(side="left")
        self.ui_locale = ttk.Combobox(
            uirow, values=list(ALL_NAMES.values()), state="readonly"
        )
        self.ui_locale.current(0)
        self.ui_locale.pack(side="left", padx=8)
        self.ui_locale.bind(
            "<<ComboboxSelected>>", lambda event: self.translate_ui(self.window)
        )
        # The Builder updates itself from the main repository's releases
        # (builder/selfupdate.py): checked at start, and on demand here.
        self.version = selfupdate.current(data_root())
        updates = ttk.Frame(root)
        updates.pack(fill="x", pady=2)
        self.version_label = ttk.Label(updates, text=self.version_text())
        self.version_label.pack(side="left")
        self.update_button = ttk.Button(updates, text="Check for updates",
                                        command=lambda: self.check_updates(manual=True))
        self.update_button.pack(side="right")
        self.translated_widgets = {}
        self.game = tk.StringVar()
        games = steam_games()
        row = ttk.Frame(root)
        row.pack(fill="x", pady=4)
        ttk.Label(row, text="PC game", width=16).pack(side="left")
        self.game_picker = ttk.Combobox(
            row, textvariable=self.game, values=[str(p) for p in games]
        )
        self.game_picker.pack(side="left", fill="x", expand=True)
        ttk.Button(row, text="Browse…", command=self.choose_game).pack(side="left")
        if games:
            self.game.set(str(games[0]))
        self.xapk = tk.StringVar()
        # The XAPK of the last build, while it is still there.
        last_xapk = load_settings(self.appdir).get("xapk")
        if isinstance(last_xapk, str) and last_xapk and Path(last_xapk).is_file():
            self.xapk.set(last_xapk)
        self.path_row(root, "Original XAPK", self.xapk, False)
        self.destination = tk.StringVar(value=str(self.appdir / "output"))
        self.path_row(root, "Output folder", self.destination, True)
        opener = ttk.Frame(root)
        opener.pack(fill="x")
        ttk.Button(opener, text="Open folder", command=self.open_output).pack(side="right")
        ttk.Label(
            root,
            text="Each build gets its own folder. Temporary files are removed automatically.",
        ).pack(anchor="w")
        options = ttk.Frame(root)
        options.pack(fill="x", pady=6)
        self.apk_only = tk.BooleanVar(value=False)
        self.data_only = tk.BooleanVar(value=False)
        self.format = tk.StringVar(value="manual")
        ttk.Radiobutton(
            options,
            text="Small APK + data ZIP",
            variable=self.format,
            value="manual",
        ).pack(side="left")
        ttk.Radiobutton(
            options, text="Offline XAPK", variable=self.format, value="xapk"
        ).pack(side="left")
        ttk.Label(
            root,
            text="ZIP: import once on the phone, or download missing data from this PC.",
        ).pack(anchor="w")
        languages = ttk.LabelFrame(root, text="Game languages to prepare", padding=6)
        languages.pack(fill="x", pady=6)
        self.languages = {}
        self.language_checks = []
        for i, code in enumerate(ALL_NAMES):
            value = tk.BooleanVar(value=code == "en_us")
            self.languages[code] = value
            check = ttk.Checkbutton(languages, text=ALL_NAMES[code], variable=value)
            check.grid(row=i // 5, column=i % 5, sticky="w", padx=6)
            self.language_checks.append(check)
        row = ttk.Frame(root)
        row.pack(fill="x")
        ttk.Label(row, text="Default game language:").pack(side="left")
        self.default = ttk.Combobox(
            row, values=["Phone system language", *ALL_NAMES.values()], state="readonly"
        )
        self.default.current(1)
        self.default.pack(side="left", padx=8)
        self.output_options = options
        # Building one half for a phone that has the other, with what each
        # is for.
        only = ttk.Frame(root)
        only.pack(fill="x", pady=(6, 0))
        ttk.Checkbutton(only, text="APK only (keep installed game data)",
                        variable=self.apk_only, command=self.apk_only_changed).pack(side="left")
        ttk.Checkbutton(only, text="Data ZIP only (keep installed APK)",
                        variable=self.data_only, command=self.data_only_changed).pack(side="left", padx=12)
        ttk.Label(root, wraplength=790,
                  text="APK only: when the game asks for a new APK; install it over the old one.").pack(anchor="w")
        ttk.Label(root, wraplength=790,
                  text="Data ZIP only: to add languages or set up the game data again on a phone that already has the app.").pack(anchor="w")
        self.build_button = ttk.Button(root, text="Build", command=self.start_build)
        self.build_button.pack(fill="x", pady=8)
        transfer = ttk.LabelFrame(root, text="Transfer game data to phone", padding=6)
        transfer.pack(fill="x")
        row = ttk.Frame(transfer)
        row.pack(fill="x")
        self.previous_button = ttk.Button(
            row, text="Transfer an existing build…", command=self.choose_catalog)
        self.previous_button.pack(side="left")

        self.ip_var = tk.StringVar()
        self.ip = ttk.Combobox(
            row, textvariable=self.ip_var, values=local_ips(), width=18
        )
        self.ip.current(0)

        self.start_button = ttk.Button(row, text="Start transfer", command=self.start_server)
        self.start_button.pack(side="left", padx=8)
        # The address, port and an existing public HTTPS server: rarely
        # needed, so behind a button of the transfer it belongs to.
        ttk.Button(row, text="Advanced connection…",
                   command=self.network_options).pack(side="right")
        self.stop_button = ttk.Button(row, text="Stop", command=self.stop_server)
        self.connect_button = ttk.Button(row, text="Show QR / connection", command=self.show_connection)
        ttk.Label(transfer, text="Reuse an output folder to transfer it again without rebuilding.").pack(anchor="w")
        self.connection = tk.StringVar(
            value="Build first, then start transfer. Scan the QR with your phone camera to install, or from TESL Reborn for game data. Use the same Wi-Fi or Tailscale."
        )
        ttk.Label(transfer, textvariable=self.connection, wraplength=790).pack(
            anchor="w", pady=6
        )
        self.qr_label = ttk.Label(transfer)
        self.qr_label.pack(side="right")
        ttk.Label(
            transfer,
            text="Transfer stops 60 seconds after the phone is ready, or after 15 minutes idle.",
        ).pack(anchor="w")
        self.text = tk.Text(root, height=12, wrap="word", state="disabled")
        self.text.pack(fill="both", expand=True, pady=8)
        self.window.protocol("WM_DELETE_WINDOW", self.close)
        self.window.after(100, self.poll)
        if getattr(sys, "frozen", False):
            selfupdate.cleanup()
            self.window.after(1500, self.check_updates)

    def version_text(self):
        return selfupdate.display(self.version) + " · " + self.version["channel"]

    def check_updates(self, manual=False):
        """Ask the release of this Builder's channel in the background."""
        self.update_button.state(["disabled"])

        def work():
            try:
                self.events.put(("update-offer", (selfupdate.check(self.version), manual)))
            except Exception as error:
                self.events.put(("update-error", (str(error), manual)))

        threading.Thread(target=work, daemon=True).start()

    def offer_update(self, offer, manual):
        # The start-up check and "Check for updates" can both offer the same
        # build; a second install overwrote the restarted Builder (WinError 32).
        if self.installing:
            return
        self.update_button.state(["!disabled"])
        if not offer:
            if manual:
                messagebox.showinfo("Builder", self.tr("You have the latest Builder.") + "\n" + self.version_text())
            return
        if not getattr(sys, "frozen", False):
            self.log(f"{selfupdate.display(offer)} is available; a source checkout does not update itself.")
            return
        if self.running:
            if manual:
                messagebox.showinfo("Builder", self.tr("Wait for the build to finish, then update."))
            return
        self.installing = True
        if not messagebox.askyesno(
            "Builder",
            self.tr("A new Builder is available. Update and restart now?")
            + f"\n{self.version_text()} → {selfupdate.display(offer)}",
        ):
            self.installing = False
            return
        self.update_button.state(["disabled"])
        self.log(f"Downloading {selfupdate.display(offer)}…")

        def work():
            try:
                shown = [0]

                def progress(percent):
                    # One line per 10 %, through the event queue (Tk is not thread-safe).
                    if percent >= shown[0] + 10 or percent == 100 and shown[0] < 100:
                        shown[0] = percent - percent % 10 if percent < 100 else 100
                        self.events.put(("log", f"Downloading {selfupdate.display(offer)}… {shown[0]}%"))

                self.events.put(("update-installed", selfupdate.install(offer, progress=progress)))
            except Exception as error:
                self.events.put(("update-error", (str(error), True)))

        threading.Thread(target=work, daemon=True).start()

    def translate_ui(self, parent):
        translations = json.loads(
            (Path(__file__).with_name("ui-text.json")).read_text(encoding="utf-8")
        )
        code = list(ALL_NAMES)[self.ui_locale.current()]

        def visit(widget):
            if "text" in widget.keys():
                key = self.translated_widgets.setdefault(
                    str(widget), str(widget["text"])
                )
                widget["text"] = translations.get(key, {}).get(code, key)
            for child in widget.winfo_children():
                visit(child)

        visit(parent)
        index = self.default.current()
        self.default.configure(values=[self.tr("Phone system language"), *ALL_NAMES.values()])
        if index >= 0:
            self.default.current(index)
        self.build_button.configure(text=self.build_text())
        if self.server and not self.server.stopped.is_set():
            self.connection.set(self.connection_details())
        elif self.server_starting:
            self.connection.set(self.tr("Checking files and starting transfer…"))
        elif self.server:
            self.connection.set(self.tr("Transfer stopped."))
        else:
            self.connection.set(self.tr("Build first, then start transfer. Scan the QR with your phone camera to install, or from TESL Reborn for game data. Use the same Wi-Fi or Tailscale."))

    def tr(self, key):
        translations = json.loads(
            Path(__file__).with_name("ui-text.json").read_text(encoding="utf-8")
        )
        return translations.get(key, {}).get(list(ALL_NAMES)[self.ui_locale.current()], key)

    def build_text(self):
        if self.running:
            return self.tr("Cancel build")
        if self.apk_only.get():
            return self.tr("Build APK only")
        if self.data_only.get():
            return self.tr("Build data ZIP only")
        return self.tr("Build")

    def data_only_changed(self):
        """The language packs, OBB and data ZIP for a phone that already has
        this APK: no APK is built, so the output format does not apply."""
        if self.data_only.get() and self.apk_only.get():
            self.apk_only.set(False)
            self.apk_only_changed()
        for widget in self.output_options.winfo_children():
            widget.state(["disabled"] if self.data_only.get() else ["!disabled"])
        self.build_button.configure(text=self.build_text())

    def apk_only_changed(self):
        only = self.apk_only.get()
        if only and self.saved_language_selection is None:
            self.saved_language_selection = (
                {code: value.get() for code, value in self.languages.items()}, self.default.current())
            for value in self.languages.values():
                value.set(False)
            self.default.set("")
        elif not only and self.saved_language_selection is not None:
            values, index = self.saved_language_selection
            for code, selected in values.items():
                self.languages[code].set(selected)
            self.default.current(index)
            self.saved_language_selection = None
        for widget in self.language_checks + list(self.output_options.winfo_children()):
            widget.state(["disabled"] if only else ["!disabled"])
        self.default.configure(state="disabled" if only else "readonly")
        if only and self.data_only.get():
            self.data_only.set(False)
        self.build_button.configure(text=self.build_text())

    def path_row(self, parent, label, variable, directory, filetypes=None):
        row = ttk.Frame(parent)
        row.pack(fill="x", pady=4)
        ttk.Label(row, text=label, width=20).pack(side="left")
        ttk.Entry(row, textvariable=variable).pack(side="left", fill="x", expand=True)

        def choose():
            path = (
                filedialog.askdirectory()
                if directory
                else filedialog.askopenfilename(
                    filetypes=filetypes or [("XAPK", "*.xapk"), ("All files", "*.*")]
                )
            )
            if path:
                variable.set(path)

        ttk.Button(row, text="Browse…", command=choose).pack(side="left")
        return row

    def open_output(self):
        """Open the latest build, or the output folder, in the file manager:
        to copy the APK and data to the phone directly."""
        folder = self.result if self.result and Path(self.result).is_dir() else Path(self.destination.get())
        try:
            folder.mkdir(parents=True, exist_ok=True)
            open_folder(folder)
        except Exception as error:
            messagebox.showerror("Builder", "\n".join([self.tr("Could not open the folder."), str(folder), str(error)]))

    def choose_game(self):
        path = filedialog.askdirectory(
            title=self.tr("Select the PC game folder or StreamingAssets")
        )
        if path:
            self.game.set(path)

    def log(self, text):
        self.events.put(("log", str(text)))

    def start_build(self):
        if self.running:
            # The button reads "Cancel build" while a build runs.
            if messagebox.askyesno("Build", self.tr("Cancel this build? Its partial output folder is removed.")):
                self.build_button.state(["disabled"])
                self.build_button.configure(text=self.tr("Cancelling…"))
                cancel_build()
            return
        if self.installing:
            # The Builder restarts once the update is in: a build started now
            # would die with it and leave a half-written result.
            messagebox.showinfo("Build", self.tr("Wait for the Builder update to finish, then build."))
            return
        try:
            game = Path(self.game.get()).resolve()
            source = Path(self.xapk.get()).resolve()
            destination = Path(self.destination.get()).resolve()
            if not self.game.get() or not self.xapk.get() or not source.is_file():
                raise ValueError("Select the PC game and original XAPK")
            assets = find_assets(game)
            ensure_outside(destination, source_roots(game, assets))
            ensure_outside(destination / ".work", source_roots(game, assets))
            selected = [c for c, v in self.languages.items() if v.get()]
            if not selected and not self.apk_only.get():
                raise ValueError("Select at least one language")
            default = (
                "system"
                if self.apk_only.get() or self.default.current() == 0
                else list(ALL_NAMES)[self.default.current() - 1]
            )
            if (
                not self.apk_only.get()
                and default != "system"
                and default not in selected
            ):
                raise ValueError("Select the default language pack")
            if self.apk_only.get() and not messagebox.askyesno(
                self.tr("APK update only"),
                self.tr(
                    "Build only the APK? Game data must already be installed on the phone. No language packs, OBB or data ZIP will be produced."
                ),
            ):
                return
            args = dict(
                game=game,
                xapk=source,
                languages=list(dict.fromkeys(TEXT_LANGUAGES.get(c, c) for c in selected)),
                default_language=default,
                embedded=not self.apk_only.get() and not self.data_only.get() and self.format.get() == "xapk",
                format="apk" if self.apk_only.get() else "data" if self.data_only.get() else self.format.get(),
                appdir=self.appdir,
                output_dir=destination,
                log=self.log,
            )
        except Exception as error:
            messagebox.showerror("Input files", str(error))
            return
        save_settings(self.appdir, xapk=str(source))
        self.running = True
        self.build_button.configure(text=self.build_text())

        def work():
            try:
                self.events.put(("built", build(**args)))
            except BuildCancelled:
                self.events.put(("cancelled", None))
            except Exception as error:
                self.events.put(("failed", str(error)))

        threading.Thread(target=work, daemon=True).start()

    def choose_catalog(self):
        path = filedialog.askdirectory(title=self.tr("Select an existing output folder"))
        if path:
            folder = Path(path)
            if (
                not (folder / "resources/catalog.json").is_file()
                and not (folder / "catalog.json").is_file()
            ):
                messagebox.showerror(
                    "Previous build",
                    "Select the build folder containing resources, not the PC game folder.",
                )
                return
            self.result = folder
            self.log("Opened previous build: " + str(self.result))

    def start_server(self):
        if self.server_starting:
            return
        if self.server and not self.server.stopped.is_set():
            return
        root = (
            self.result / "resources"
            if self.result and (self.result / "resources/catalog.json").exists()
            else self.result
        )
        if not root:
            messagebox.showinfo(
                "Transfer",
                "Build first, or open resources/catalog.json from a previous build.",
            )
            return
        try:
            port = int(self.port.get())
            cert = self.cert.get().strip() or None
            key = self.key.get().strip() or None
            public = self.public_url.get().strip()
            if not 0 <= port <= 65535:
                raise ValueError("Invalid port")
            if bool(cert) != bool(key):
                raise ValueError("Both certificate and private key are required")
            if public:
                parsed = urlsplit(public)
                if (
                    parsed.scheme != "https"
                    or not parsed.hostname
                    or parsed.username
                    or parsed.password
                    or parsed.query
                    or parsed.fragment
                ):
                    raise ValueError(
                        "Public internet requires an HTTPS URL without credentials or query"
                    )
            if cert and not public:
                raise ValueError("Enter the HTTPS address matching your certificate")
        except ValueError as error:
            messagebox.showerror("Connection", str(error))
            return

        self.server_starting = True
        self.start_button.state(["disabled"])
        self.previous_button.state(["disabled"])
        self.connection.set(self.tr("Checking files and starting transfer…"))

        def transfer_log(message):
            self.log(message)
            try:
                target = root.parent if root.name == "resources" else root
                with (target / "transfer.log").open("a", encoding="utf-8") as stream:
                    stream.write(datetime.now(timezone.utc).isoformat() + " " + str(message) + "\n")
            except OSError:
                pass

        # Listen on the chosen address only, not on every network of the PC.
        # A public HTTPS address goes through a proxy on this PC (Tailscale
        # Serve, a web server), which may connect from anywhere: all then.
        host = "0.0.0.0" if public else (self.ip.get().strip() or "0.0.0.0")

        def start():
            nonlocal host
            try:
                try:
                    probe = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET)
                    try:
                        probe.bind((host, 0))
                    finally:
                        probe.close()
                except OSError:
                    transfer_log(f"{host} is not an address of this PC; listening on all networks.")
                    host = "0.0.0.0"
                self.events.put(
                    (
                        "server",
                        (
                            ResourceServer(
                                root,
                                host=host,
                                log=transfer_log,
                                port=port,
                                cert=cert,
                                key=key,
                                # Named after channel and build (TESL-Reborn-Test-build46.apk);
                                # older builds used tesl-reborn.apk.
                                # The build folder holds the APK and resources/;
                                # an old layout kept catalog.json in the build
                                # folder itself, whose parent is shared by all
                                # builds, so only that folder is searched then.
                                apk=next(
                                    (path for pattern in ("*.apk", "*.xapk")
                                     for path in sorted((root.parent if root.name == "resources" else root).glob(pattern))
                                     if path.is_file()),
                                    None,
                                ),
                            ).start(),
                            public,
                        ),
                    )
                )
            except Exception as error:
                self.events.put(("server-error", str(error)))

        threading.Thread(target=start, daemon=True).start()

    def network_options(self):
        dialog = tk.Toplevel(self.window)
        dialog.title(self.tr("Advanced connection…"))
        dialog.geometry("700x280")
        ttk.Label(
            dialog,
            text="Wi-Fi and Tailscale need no certificate. These optional settings are only for an existing public HTTPS server.",
        ).pack(anchor="w", padx=8, pady=8)
        row = ttk.Frame(dialog)
        row.pack(fill="x", padx=8)
        ttk.Label(row, text="PC address (Wi-Fi / Tailscale)").pack(side="left")
        ttk.Combobox(row, textvariable=self.ip_var, values=local_ips()).pack(
            side="left"
        )
        self.path_row(
            dialog,
            "Certificate PEM",
            self.cert,
            False,
            [("PEM certificate", "*.pem *.crt"), ("All files", "*.*")],
        )
        self.path_row(
            dialog,
            "Private key PEM",
            self.key,
            False,
            [("PEM key", "*.pem *.key"), ("All files", "*.*")],
        )
        row = ttk.Frame(dialog)
        row.pack(fill="x", padx=8, pady=5)
        ttk.Label(row, text="Public HTTPS URL", width=20).pack(side="left")
        ttk.Entry(row, textvariable=self.public_url).pack(
            side="left", fill="x", expand=True
        )
        row = ttk.Frame(dialog)
        row.pack(fill="x", padx=8, pady=5)
        ttk.Label(row, text="Server port (0 = auto)", width=25).pack(side="left")
        ttk.Entry(row, textvariable=self.port, width=10).pack(side="left")
        ttk.Label(
            dialog,
            text="Leave these fields empty for Wi-Fi or Tailscale.",
        ).pack(anchor="w", padx=8)
        ttk.Button(dialog, text="Done", command=dialog.destroy).pack(pady=8)
        self.translate_ui(dialog)

    def stop_server(self):
        if self.server:
            self.stop_button.state(["disabled"])
            threading.Thread(target=self.server.stop, daemon=True).start()

    def copy_connection(self):
        if not self.server or self.server.stopped.is_set():
            return
        self.window.clipboard_clear()
        self.window.clipboard_append(self.connection.get())

    def connection_details(self):
        return self.tr("Install / connect: {link}\nAddress: {url}\nConnection code: {code}").format(
            link=self.server.connection_url(self.transfer_url), url=self.transfer_url, code=self.server.token)

    def show_connection(self):
        if not self.server or self.server.stopped.is_set():
            return
        if self.connection_popup and self.connection_popup.winfo_exists():
            self.connection_popup.lift()
            return
        popup = tk.Toplevel(self.window)
        self.connection_popup = popup
        popup.title(self.tr("Connect your phone"))
        ttk.Label(popup,
            text="Scan with your phone camera to install the APK, or scan inside TESL Reborn to download game data.",
            padding=12, wraplength=370).pack()
        try:
            import qrcode
            from PIL import ImageTk
            large = ImageTk.PhotoImage(qrcode.make(self.server.connection_url(self.transfer_url)).resize((360, 360)))
            label = ttk.Label(popup, image=large)
            label.image = large
            label.pack(padx=12)
        except ImportError:
            self.log("QR unavailable; enter the address and code manually.")
        ttk.Label(popup, textvariable=self.connection, padding=12, wraplength=440).pack()
        ttk.Button(popup, text="Copy connection details", command=self.copy_connection).pack(pady=4)
        ttk.Label(popup, text="Keep this builder open until the phone is ready.", padding=12).pack()
        ttk.Button(popup, text="Close", command=popup.destroy).pack(pady=8)
        self.translate_ui(popup)

    def poll(self):
        try:
            while True:
                kind, value = self.events.get_nowait()
                if kind == "log":
                    self.text.configure(state="normal")
                    self.text.insert("end", value + "\n")
                    self.text.see("end")
                    self.text.configure(state="disabled")
                elif kind == "cancelled":
                    self.running = False
                    self.build_button.state(["!disabled"])
                    self.build_button.configure(text=self.build_text())
                    self.log(self.tr("Build cancelled. The partial output folder was removed."))
                elif kind in ("built", "failed"):
                    self.running = False
                    self.build_button.state(["!disabled"])
                    self.build_button.configure(text=self.build_text())
                    if kind == "built":
                        self.result = value
                        self.log("Output: " + str(value))
                        messagebox.showinfo("Done", "Build complete.\n" + str(value))
                    else:
                        self.log("ERROR: " + value)
                        messagebox.showerror("Build failed", value)
                elif kind == "server":
                    self.server_starting = False
                    self.server, public = value
                    self.transfer_url = public.rstrip("/") + "/" if public else f"http://{self.ip.get()}:{self.server.port}/"
                    self.connection.set(self.connection_details())
                    self.stop_button.state(["!disabled"])
                    self.stop_button.pack(side="left")
                    self.connect_button.pack(side="left", padx=8)
                    self.show_connection()
                elif kind == "update-offer":
                    self.offer_update(*value)
                elif kind == "update-error":
                    message, manual = value
                    self.installing = False
                    self.update_button.state(["!disabled"])
                    self.log("Builder update check failed: " + message)
                    if manual:
                        messagebox.showerror("Builder", message)
                elif kind == "update-installed":
                    self.log("Builder updated. Restarting…")
                    self.stop_server()
                    try:
                        selfupdate.restart(value)
                    except OSError as error:
                        self.installing = False
                        messagebox.showerror("Builder", f"The new Builder is installed but could not start: {error}\nStart it yourself: {value}")
                    else:
                        self.window.destroy()
                        return
                elif kind == "server-error":
                    self.server_starting = False
                    self.start_button.state(["!disabled"])
                    self.previous_button.state(["!disabled"])
                    messagebox.showerror("Transfer", value)
        except queue.Empty:
            pass
        except Exception as error:
            # One failing event must not stop the window from handling the
            # rest: the log, the build result and the transfer state.
            self.log(f"ERROR: {type(error).__name__}: {error}")
        if self.server and not self.server_starting and self.server.stopped.is_set():
            self.connection.set(self.tr("Transfer stopped."))
            self.stop_button.pack_forget()
            self.connect_button.pack_forget()
            self.start_button.state(["!disabled"])
            self.previous_button.state(["!disabled"])
            if self.connection_popup and self.connection_popup.winfo_exists():
                self.connection_popup.destroy()
            self.connection_popup = None
            self.qr_label.configure(image="")
            self.qr = None
        self.window.after(100, self.poll)

    def close(self):
        if self.installing:
            messagebox.showinfo(
                "Builder",
                "Wait for the Builder update to finish. Closing now could leave no Builder in its folder.",
            )
            return
        if self.running:
            messagebox.showinfo(
                "Build",
                "Wait for the build to finish. Closing now would leave an incomplete result.",
            )
            return
        self.stop_server()
        self.window.destroy()


def main():
    window = tk.Tk()
    BuilderWindow(window)
    window.mainloop()


if __name__ == "__main__":
    main()
