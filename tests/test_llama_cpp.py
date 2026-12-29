import unittest
from unittest.mock import Mock, patch

from src.interface import llama_cpp


class LlamaCppLauncherTests(unittest.TestCase):
    def test_batch_file_is_called_from_project_directory(self):
        process = Mock()
        process.wait.return_value = 0

        with patch.object(llama_cpp.subprocess, "Popen", return_value=process) as popen:
            result = llama_cpp.main()

        self.assertEqual(result, 0)
        command = popen.call_args.args[0]
        self.assertEqual(
            command,
            ["cmd.exe", "/d", "/c", "call", "start_llm.bat"],
        )
        self.assertEqual(popen.call_args.kwargs["cwd"], str(llama_cpp.ROOT_DIR))
