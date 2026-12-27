# 按“python 脚本.py”的方式执行笔记里的一段代码，返回退出码。由 python.js 调用，最后一个表达式是入口。


def _prepare():
    import asyncio
    import os
    import random
    import re
    import sys
    import time
    import traceback

    COMPUTER = "这段代码请在电脑上运行。"
    BLOCKED = {
        "subprocess.Popen": "手机上不能启动其他程序",
        "os.system": "手机上不能启动其他程序",
        "os.exec": "手机上不能启动其他程序",
        "os.posix_spawn": "手机上不能启动其他程序",
        "os.fork": "手机上不能启动其他程序",
        "_thread.start_new_thread": "手机上不能用多线程",
        "_thread.start_joinable_thread": "手机上不能用多线程",
        "socket.getaddrinfo": "手机上运行的代码不能联网",
        "socket.connect": "手机上运行的代码不能联网",
    }
    CHANGES = {"os.mkdir", "os.remove", "os.rename", "os.rmdir", "os.truncate"}
    WRITE = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
    READ_ONLY = "手机上运行的代码不能写文件"
    active = False

    class Unavailable(PermissionError):
        """手机上做不到。报错时按 PermissionError 显示。"""

    Unavailable.__name__ = Unavailable.__qualname__ = "PermissionError"
    Unavailable.__module__ = "builtins"

    def writable(path):
        # 临时文件只在内存里，运行完就没了，可以写。
        path = os.path.abspath(os.fsdecode(path))
        return path.startswith("/tmp/") or path == "/dev/null"

    def guard(event, args):
        if not active:
            return
        if event in BLOCKED:
            raise Unavailable(BLOCKED[event])
        if event == "open":
            path, _, flags = args
            if isinstance(path, (str, bytes)) and flags & WRITE and not writable(path):
                raise Unavailable(READ_ONLY)
        elif event in CHANGES and isinstance(args[0], (str, bytes)) and not writable(args[0]):
            raise Unavailable(READ_ONLY)

    class Loop(asyncio.BaseEventLoop):
        """浏览器里的事件循环要等代码执行完才转，asyncio.run() 会提前返回。换成一个普通的、会阻塞的。"""

        def __init__(self):
            super().__init__()
            self._selector = self

        def select(self, timeout):
            if timeout is None:
                raise RuntimeError("asyncio 在等待一个不会发生的事件")
            if timeout > 0:
                time.sleep(timeout)
            return ()

        def _process_events(self, events):
            pass

        def _write_to_self(self):
            pass

    def hint(error):
        if isinstance(error, ModuleNotFoundError) and error.name:
            return f"手机上没有 {error.name.split('.')[0]} 这个包，{COMPUTER}"
        if isinstance(error, OSError) and "does not support processes" in str(error):
            return f"{BLOCKED['subprocess.Popen']}，{COMPUTER}"
        if type(error).__name__ == "ZoneInfoNotFoundError":
            return f"手机上没有时区数据，{COMPUTER}"
        if isinstance(error, FileNotFoundError):
            return "手机上运行的代码读不到笔记本里的文件。需要读文件时，用 input 块的 file 参数，或者在电脑上运行。"
        # 标准库可能把它包成别的错误再抛出来，比如 URLError。
        while error:
            if isinstance(error, Unavailable):
                return COMPUTER
            error = error.__cause__ or error.__context__
        return ""

    def report(error):
        trace = error.__traceback__
        while trace and trace.tb_frame.f_code.co_filename != "snippet.py":
            trace = trace.tb_next
        note = hint(error)
        # Pyodide 在这类错误后面附了自己的安装说明，在这里用不上。
        if note and error.args and "yodide" in str(error):
            first = re.split(r"\.? *\n", str(error.args[0]))[0]
            name = getattr(error, "name", None)
            error.args = (f"No module named {name!r}" if name else first,)
        shown = traceback.TracebackException(type(error), error, trace)
        if note:
            # 原因已经说清楚了，标准库内部的调用过程没有用处。
            shown.stack = traceback.StackSummary.from_list([f for f in shown.stack if f.filename == "snippet.py"])
            shown.__cause__ = shown.__context__ = None
        sys.stderr.write("".join(shown.format()) + (f"\n{note}\n" if note else ""))

    def run(code, env):
        nonlocal active
        import atexit
        import json

        # 从快照恢复的解释器，这些状态和上次一模一样，要重新来过。
        random.seed()
        sys.modules.pop("tempfile", None)
        os.environ.clear()
        os.environ.update({"HOME": "/tmp", "LANG": "en_US.UTF-8", "PYTHONIOENCODING": "utf-8", **json.loads(env)})
        sys.stdin = open(0, encoding="utf-8", closefd=False)
        sys.stdout = open(1, "w", encoding="utf-8", closefd=False, buffering=1)
        sys.stderr = open(2, "w", encoding="utf-8", closefd=False, buffering=1, errors="backslashreplace")
        for stream in (sys.stdout, sys.stderr):
            stream.reconfigure(write_through=True)
        asyncio.set_event_loop(None)
        asyncio._set_running_loop(None)
        asyncio.new_event_loop = asyncio.events.new_event_loop = Loop

        os.makedirs("/note", exist_ok=True)
        os.chdir("/note")
        with open("snippet.py", "w", encoding="utf-8") as file:
            file.write(code)
        sys.argv = ["snippet.py"]
        sys.dont_write_bytecode = True
        main = type(sys)("__main__")
        main.__file__ = "snippet.py"
        sys.modules["__main__"] = main
        sys.addaudithook(guard)
        active = True

        status = 0
        try:
            exec(compile(code, "snippet.py", "exec"), main.__dict__)
        except SystemExit as error:
            if isinstance(error.code, int):
                status = error.code & 0xFF
            elif error.code is not None:
                print(error.code, file=sys.stderr)
                status = 1
        except BaseException as error:
            report(error)
            status = 1
        try:
            atexit._run_exitfuncs()
            sys.stdout.flush()
            sys.stderr.flush()
        except BaseException:
            pass
        return status

    return run


_prepare()
