#include <cstdio>
#include <string>
#include <thread>
#include <vector>

int main() {
    const std::vector<int> numbers = {2, 3, 5, 7};
    std::string result;
    std::thread worker([&] {
        int sum = 0;
        for (int number : numbers)
            sum += number;
        result = "standalone " + std::to_string(sum);
    });
    worker.join();
    if (result != "standalone 17")
        return 1;
    std::puts("WORS_CXX_SMOKE_PASSED");
    return 0;
}
